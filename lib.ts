/**
 * Shared helpers for the GalNet crawler: paths, JSON IO, rate limiting and
 * a retry-aware HTTP client.
 */
import { mkdir, readFile, readdir, rename, writeFile } from "node:fs/promises";
import path from "node:path";

export const USER_AGENT =
  "Mozilla/5.0 (X11; Linux x86_64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/159.0.0.0 Safari/537.36";

export const RESULTS_DIR = "results";
export const MARKDOWN_DIR = path.join(RESULTS_DIR, "markdown");
export const IMAGES_DIR = path.join(RESULTS_DIR, "images");
export const IMAGE_MAP_PATH = path.join(RESULTS_DIR, "image_map.json");
export const IMAGE_FILES_PATH = path.join(RESULTS_DIR, "image_files.json");
export const IMAGE_FAILURES_PATH = path.join(RESULTS_DIR, "image_failures.json");
export const CRAWL_FAILURES_PATH = path.join(RESULTS_DIR, "crawl_failures.json");
export const ALL_INDEX_PATH = path.join(RESULTS_DIR, "all.json");
export const NO_IMAGES_JSON = path.join(RESULTS_DIR, "no-images.json");
export const NO_IMAGES_MD = path.join(RESULTS_DIR, "no-images.md");

/**
 * The GalNet site groups articles by a timezone that is exactly UTC+8
 * (an article stamped 16:00Z on Dec 31 shows up in the next year's listing),
 * so every published instant is midnight in that zone.
 */
export const SITE_TZ_OFFSET_MS = 8 * 60 * 60 * 1000;

export interface IndexEntry {
  year: number;
  title: string;
  date: number;
  banner: string | null;
  article_url: string;
}

export interface PublishedParts {
  year: number;
  month: number;
  day: number;
  iso: string;
}

export const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

export async function readJson<T>(file: string, fallback: T): Promise<T> {
  try {
    return JSON.parse(await readFile(file, "utf8")) as T;
  } catch (err) {
    if ((err as NodeJS.ErrnoException).code === "ENOENT") return fallback;
    throw err;
  }
}

export async function writeJsonAtomic(file: string, data: unknown): Promise<void> {
  await mkdir(path.dirname(file), { recursive: true });
  const tmp = `${file}.tmp-${process.pid}`;
  await writeFile(tmp, JSON.stringify(data, null, 2) + "\n", "utf8");
  await rename(tmp, file);
}

/** Spaces out request start times so we never exceed `rps`. */
export class RateLimiter {
  #intervalMs: number;
  #nextAt = 0;
  #pausedUntil = 0;

  constructor(requestsPerSecond: number) {
    this.#intervalMs = requestsPerSecond > 0 ? 1000 / requestsPerSecond : 0;
  }

  /** Globally back off, e.g. after a 429/503. */
  penalize(ms: number): void {
    this.#pausedUntil = Math.max(this.#pausedUntil, Date.now() + ms);
  }

  async wait(): Promise<void> {
    const now = Date.now();
    const at = Math.max(now, this.#nextAt, this.#pausedUntil);
    this.#nextAt = at + this.#intervalMs;
    if (at > now) await sleep(at - now);
  }
}

export class FetchError extends Error {
  status: number | undefined;
  retryable: boolean;
  retryAfterMs: number | undefined;

  constructor(
    message: string,
    opts: { status?: number; retryable?: boolean; retryAfterMs?: number; cause?: unknown } = {},
  ) {
    super(message, { cause: opts.cause });
    this.name = "FetchError";
    this.status = opts.status;
    this.retryable = opts.retryable ?? false;
    this.retryAfterMs = opts.retryAfterMs;
  }
}

function parseRetryAfter(value: string | null): number | undefined {
  if (!value) return undefined;
  const seconds = Number(value);
  if (Number.isFinite(seconds)) return Math.max(0, seconds * 1000);
  const at = Date.parse(value);
  return Number.isFinite(at) ? Math.max(0, at - Date.now()) : undefined;
}

const NETWORK_CODES = new Set([
  "ECONNRESET",
  "ECONNREFUSED",
  "ETIMEDOUT",
  "EAI_AGAIN",
  "ENOTFOUND",
  "EPIPE",
  "EHOSTUNREACH",
  "ENETUNREACH",
  "UND_ERR_CONNECT_TIMEOUT",
  "UND_ERR_SOCKET",
  "UND_ERR_HEADERS_TIMEOUT",
  "UND_ERR_BODY_TIMEOUT",
  "UND_ERR_CLOSED",
]);

export function isRetryable(err: unknown): boolean {
  if (err instanceof FetchError) return err.retryable;
  const e = err as { name?: string; code?: string; cause?: { code?: string } };
  if (e?.name === "AbortError" || e?.name === "TimeoutError") return true;
  const code = e?.code ?? e?.cause?.code;
  return code !== undefined && NETWORK_CODES.has(code);
}

export function errorMessage(err: unknown): string {
  if (err instanceof FetchError) return err.message;
  if (err instanceof Error) {
    const code = (err.cause as { code?: string } | undefined)?.code;
    return code ? `${err.message} (${code})` : err.message;
  }
  return String(err);
}

export interface RetryOptions {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  onRetry?: (err: unknown, attempt: number, delayMs: number) => void;
}

/** Retries only transient failures (network errors, 408/425/429/5xx). */
export async function withRetry<T>(fn: () => Promise<T>, opts: RetryOptions = {}): Promise<T> {
  const attempts = Math.max(1, opts.attempts ?? 5);
  const baseDelayMs = opts.baseDelayMs ?? 750;
  const maxDelayMs = opts.maxDelayMs ?? 30_000;

  let lastError: unknown;
  for (let attempt = 1; attempt <= attempts; attempt++) {
    try {
      return await fn();
    } catch (err) {
      lastError = err;
      if (attempt === attempts || !isRetryable(err)) break;
      let delay = Math.min(maxDelayMs, baseDelayMs * 2 ** (attempt - 1));
      delay *= 0.5 + Math.random(); // jitter
      const retryAfter = err instanceof FetchError ? err.retryAfterMs : undefined;
      if (retryAfter) delay = Math.max(delay, Math.min(retryAfter, maxDelayMs));
      delay = Math.round(delay);
      opts.onRetry?.(err, attempt, delay);
      await sleep(delay);
    }
  }
  throw lastError;
}

export interface HttpResult {
  bytes: Buffer;
  contentType: string | null;
  status: number;
}

/** GET with a hard timeout; throws FetchError carrying retryability. */
export async function httpGet(
  url: string,
  limiter: RateLimiter,
  opts: { timeoutMs?: number; headers?: Record<string, string> } = {},
): Promise<HttpResult> {
  await limiter.wait();
  const timeoutMs = opts.timeoutMs ?? 30_000;

  let response: Response;
  try {
    response = await fetch(url, {
      headers: {
        "User-Agent": USER_AGENT,
        Accept: "text/html,application/xhtml+xml,image/avif,image/webp,image/*;q=0.8,*/*;q=0.5",
        "Accept-Language": "en-GB,en;q=0.9",
        ...opts.headers,
      },
      redirect: "follow",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    throw new FetchError(`network error: ${errorMessage(err)}`, { retryable: true, cause: err });
  }

  if (!response.ok) {
    const retryAfterMs = parseRetryAfter(response.headers.get("retry-after"));
    const retryable =
      response.status === 408 ||
      response.status === 425 ||
      response.status === 429 ||
      response.status >= 500;
    if (response.status === 429 || response.status === 503) {
      limiter.penalize(retryAfterMs ?? 2_000);
    }
    throw new FetchError(`HTTP ${response.status} ${response.statusText}`, {
      status: response.status,
      retryable,
      retryAfterMs,
    });
  }

  return {
    bytes: Buffer.from(await response.arrayBuffer()),
    contentType: response.headers.get("content-type"),
    status: response.status,
  };
}

/** Runs `fn` over `items` with at most `limit` concurrent calls. */
export async function pool<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  const out = new Array<R>(items.length);
  let cursor = 0;
  const workers = Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
    for (;;) {
      const index = cursor++;
      if (index >= items.length) return;
      out[index] = await fn(items[index], index);
    }
  });
  await Promise.all(workers);
  return out;
}

export async function loadIndexEntries(dir = RESULTS_DIR): Promise<IndexEntry[]> {
  const files = (await readdir(dir)).filter((f) => /^\d{4}\.json$/.test(f)).sort();
  const entries: IndexEntry[] = [];
  for (const file of files) {
    const year = Number(file.slice(0, 4));
    const rows = JSON.parse(await readFile(path.join(dir, file), "utf8")) as Omit<
      IndexEntry,
      "year"
    >[];
    for (const row of rows) entries.push({ year, ...row });
  }
  return entries;
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

export function publishedDate(date: number): PublishedParts {
  const d = new Date(date + SITE_TZ_OFFSET_MS);
  const year = d.getUTCFullYear();
  const month = d.getUTCMonth() + 1;
  const day = d.getUTCDate();
  return { year, month, day, iso: `${year}-${pad2(month)}-${pad2(day)}` };
}

export function formatDuration(ms: number): string {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m${pad2(s % 60)}s`;
  return `${Math.floor(m / 60)}h${pad2(m % 60)}m`;
}
