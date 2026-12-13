/**
 * Content-addressed image store.
 *
 * Two-stage de-duplication:
 *   1. by URL        — an already-seen URL is never downloaded twice.
 *   2. by SHA-256    — different URLs serving identical bytes share one file.
 *
 * State lives in three JSON files so the process can be stopped and resumed:
 *   image_map.json      url    -> sha256
 *   image_files.json    sha256 -> { file, mime, size, sources }
 *   image_failures.json url[]  entries that could not be fetched
 *
 * `filesDir` holds the image binaries; `stateDir` holds the three JSON files
 * (defaults to `filesDir`, so a self-contained store is a single directory).
 */
import { access, mkdir, writeFile } from "node:fs/promises";
import path from "node:path";
import { createHash } from "node:crypto";
import {
  IMAGES_DIR,
  type HttpResult,
  type RateLimiter,
  errorMessage,
  httpGet,
  readJson,
  withRetry,
  writeJsonAtomic,
} from "./lib.ts";

export interface ImageFileRecord {
  file: string;
  mime: string;
  size: number;
  /** URLs that hashed to this content. */
  sources: string[];
}

interface Sniffed {
  ext: string;
  mime: string;
}

/** Identify the image type from magic bytes, falling back to Content-Type. */
export function sniffImage(bytes: Buffer, contentType: string | null): Sniffed {
  if (
    bytes.length >= 8 &&
    bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]))
  )
    return { ext: "png", mime: "image/png" };
  if (bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff)
    return { ext: "jpg", mime: "image/jpeg" };
  if (
    bytes.length >= 12 &&
    bytes.toString("latin1", 0, 4) === "RIFF" &&
    bytes.toString("latin1", 8, 12) === "WEBP"
  )
    return { ext: "webp", mime: "image/webp" };
  if (bytes.length >= 6 && bytes.toString("latin1", 0, 4) === "GIF8")
    return { ext: "gif", mime: "image/gif" };
  if (bytes.length >= 2 && bytes[0] === 0x42 && bytes[1] === 0x4d)
    return { ext: "bmp", mime: "image/bmp" };
  if (bytes.length >= 12 && bytes.toString("latin1", 4, 8) === "ftyp") {
    const brand = bytes.toString("latin1", 8, 12);
    if (brand === "avif" || brand === "avis") return { ext: "avif", mime: "image/avif" };
    return { ext: "heic", mime: "image/heic" };
  }
  if (bytes.length >= 4 && bytes.toString("latin1", 0, 4) === "<svg")
    return { ext: "svg", mime: "image/svg+xml" };
  const ct = (contentType ?? "").split(";")[0].trim().toLowerCase();
  const known: Record<string, Sniffed> = {
    "image/png": { ext: "png", mime: "image/png" },
    "image/jpeg": { ext: "jpg", mime: "image/jpeg" },
    "image/webp": { ext: "webp", mime: "image/webp" },
    "image/gif": { ext: "gif", mime: "image/gif" },
    "image/avif": { ext: "avif", mime: "image/avif" },
    "image/svg+xml": { ext: "svg", mime: "image/svg+xml" },
  };
  return known[ct] ?? { ext: "bin", mime: ct || "application/octet-stream" };
}

export class ImageStore {
  #dir: string;
  #mapPath: string;
  #filesPath: string;
  #failuresPath: string;
  #map: Record<string, string>;
  #files: Record<string, ImageFileRecord>;
  #failures: Set<string>;
  #inflight = new Map<string, Promise<string>>();
  #dirty = false;

  private constructor(
    dir: string,
    stateDir: string,
    map: Record<string, string>,
    files: Record<string, ImageFileRecord>,
    failures: Set<string>,
  ) {
    this.#dir = dir;
    this.#mapPath = path.join(stateDir, "image_map.json");
    this.#filesPath = path.join(stateDir, "image_files.json");
    this.#failuresPath = path.join(stateDir, "image_failures.json");
    this.#map = map;
    this.#files = files;
    this.#failures = failures;
  }

  static async load(filesDir = IMAGES_DIR, stateDir = filesDir): Promise<ImageStore> {
    await mkdir(filesDir, { recursive: true });
    const map = await readJson<Record<string, string>>(path.join(stateDir, "image_map.json"), {});
    const rawFiles = await readJson<Record<string, ImageFileRecord>>(
      path.join(stateDir, "image_files.json"),
      {},
    );
    const failures = new Set(
      await readJson<string[]>(path.join(stateDir, "image_failures.json"), []),
    );
    return new ImageStore(filesDir, stateDir, map, rawFiles, failures);
  }

  get dir(): string {
    return this.#dir;
  }

  /** Drop map entries whose file vanished from disk (manual cleanup, failed move). */
  async verify(): Promise<number> {
    let dropped = 0;
    for (const [url, hash] of Object.entries(this.#map)) {
      const record = this.#files[hash];
      if (!record) {
        delete this.#map[url];
        dropped++;
        continue;
      }
      try {
        await access(path.join(this.#dir, record.file));
      } catch {
        delete this.#map[url];
        dropped++;
      }
    }
    if (dropped > 0) this.#dirty = true;
    return dropped;
  }

  hashOf(url: string | null | undefined): string | undefined {
    return url ? this.#map[url] : undefined;
  }

  fileOf(hash: string): ImageFileRecord | undefined {
    return this.#files[hash];
  }

  get stats() {
    return {
      urls: Object.keys(this.#map).length,
      files: Object.keys(this.#files).length,
      failures: this.#failures.size,
      bytes: Object.values(this.#files).reduce((sum, f) => sum + f.size, 0),
    };
  }

  /**
   * Ensure `url` is stored locally and return its hash.
   * Concurrent callers for the same URL share one download.
   */
  async ensure(url: string, limiter: RateLimiter, attempts = 5): Promise<string> {
    const known = this.#map[url];
    if (known && this.#files[known]) return known;

    const pending = this.#inflight.get(url);
    if (pending) return pending;

    const task = (async () => {
      let result: HttpResult;
      try {
        result = await withRetry(
          () =>
            httpGet(url, limiter, {
              timeoutMs: 45_000,
              headers: { Accept: "image/avif,image/webp,image/*,*/*;q=0.8" },
            }),
          { attempts },
        );
      } catch (err) {
        this.#failures.add(url);
        this.#dirty = true;
        throw new Error(`image ${url}: ${errorMessage(err)}`);
      }

      const hash = createHash("sha256").update(result.bytes).digest("hex");
      const existing = this.#files[hash];

      if (existing) {
        // Different URL, identical bytes: reuse the file.
        if (!existing.sources.includes(url)) {
          existing.sources.push(url);
          this.#dirty = true;
        }
      } else {
        const { ext, mime } = sniffImage(result.bytes, result.contentType);
        const file = `${hash}.${ext}`;
        const target = path.join(this.#dir, file);
        try {
          await access(target);
        } catch {
          await writeFile(target, result.bytes);
        }
        this.#files[hash] = { file, mime, size: result.bytes.length, sources: [url] };
        this.#dirty = true;
      }

      this.#map[url] = hash;
      this.#failures.delete(url);
      this.#dirty = true;
      return hash;
    })().finally(() => this.#inflight.delete(url));

    this.#inflight.set(url, task);
    return task;
  }

  async save(): Promise<void> {
    if (!this.#dirty) return;
    const sortedFiles = Object.fromEntries(
      Object.entries(this.#files).sort(([a], [b]) => a.localeCompare(b)),
    );
    const sortedMap = Object.fromEntries(
      Object.entries(this.#map).sort(([a], [b]) => a.localeCompare(b)),
    );
    const failures = [...this.#failures].sort();
    await writeJsonAtomic(this.#mapPath, sortedMap);
    await writeJsonAtomic(this.#filesPath, sortedFiles);
    await writeJsonAtomic(this.#failuresPath, failures);
    this.#dirty = false;
  }
}
