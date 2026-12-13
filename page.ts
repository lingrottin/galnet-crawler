#!/usr/bin/env node
/**
 * Step 3: crawl each GalNet article, convert its body to Markdown and store the
 * result grouped by month at
 *
 *     results/markdown/<year>/<month>.json
 *
 * GalNet article bodies never contain images, so the only artwork is the
 * listing banner. `banner` holds that image's SHA-256; resolve it through
 * results/image_map.json / image_files.json (sha256 -> file in results/images/),
 * or find the file directly as results/images/<sha256>.*
 *
 *   node page.ts [--concurrency 4] [--rps 3] [--retries 5] [--year 3301] [--limit 50]
 *   node page.ts --retry-failed        # only retry results/crawl_failures.json
 *
 * The run is resumable: articles already present in the month files are skipped,
 * and per-article failures are recorded in results/crawl_failures.json.
 */
import path from "node:path";
import { parseHTML } from "linkedom";
import { ImageStore } from "./imagestore.ts";
import { renderBody } from "./render.ts";
import {
  ALL_INDEX_PATH,
  CRAWL_FAILURES_PATH,
  IMAGES_DIR,
  MARKDOWN_DIR,
  RESULTS_DIR,
  RateLimiter,
  errorMessage,
  formatDuration,
  httpGet,
  pool,
  publishedDate,
  readJson,
  withRetry,
  writeJsonAtomic,
} from "./lib.ts";

const ARTICLE_SELECTOR = "div.v-news-galnet-article div.v-news-galnet-article__body";

interface IndexedArticle {
  title: string;
  date: number;
  banner: string | null;
  article_url: string;
  published: string;
  year: number;
}

export interface ArticleRecord {
  url: string;
  title: string;
  date: number;
  published: string;
  /** SHA-256 of the listing banner image; null when it has none or it is gone. */
  banner: string | null;
  /** Why `banner` is null, when the listing advertised one but it is unusable. */
  banner_error?: string;
  /** Markdown body; GalNet bodies are prose only, so this is complete. */
  content: string;
  word_count: number;
  fetched_at: string;
}

interface CrawlFailure {
  url: string;
  title: string;
  error: string;
  at: string;
}

function parseArgs(argv: string[]) {
  const opts = {
    concurrency: 4,
    rps: 3,
    retries: 5,
    year: null as number | null,
    limit: Infinity,
    retryFailed: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => argv[++i];
    if (arg === "--concurrency") opts.concurrency = Number(value());
    else if (arg === "--rps") opts.rps = Number(value());
    else if (arg === "--retries") opts.retries = Number(value());
    else if (arg === "--year") opts.year = Number(value());
    else if (arg === "--limit") opts.limit = Number(value());
    else if (arg === "--retry-failed") opts.retryFailed = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

const pad2 = (n: number): string => String(n).padStart(2, "0");
const monthFile = (date: number): string => {
  const p = publishedDate(date);
  return path.join(MARKDOWN_DIR, String(p.year), `${pad2(p.month)}.json`);
};

async function readMonth(file: string): Promise<ArticleRecord[]> {
  return readJson<ArticleRecord[]>(file, []);
}

async function crawlArticle(
  article: IndexedArticle,
  store: ImageStore,
  limiter: RateLimiter,
): Promise<ArticleRecord> {
  const articleUrl = new URL(article.article_url);

  const { bytes } = await withRetry(
    () => httpGet(articleUrl.toString(), limiter, { timeoutMs: 45_000 }),
    {
      attempts: opts.retries,
      onRetry: (err, attempt, delay) =>
        console.warn(
          `  retry ${attempt} in ${delay}ms for ${articleUrl.pathname}: ${errorMessage(err)}`,
        ),
    },
  );

  const html = bytes.toString("utf8");
  const { document } = parseHTML(html);
  const body = document.querySelector(ARTICLE_SELECTOR);
  if (!body) throw new Error(`body not found for selector "${ARTICLE_SELECTOR}"`);

  const content = renderBody(body as unknown as Element);

  // The banner is the article's only artwork. Its hash is the canonical link.
  // A dead banner image must not cost us the article: degrade to null.
  let banner: string | null = null;
  let bannerError: string | undefined;
  if (article.banner) {
    try {
      banner = await store.ensure(article.banner, limiter, opts.retries);
    } catch (err) {
      bannerError = errorMessage(err);
      console.warn(`  banner unavailable, continuing without it: ${article.article_url}`);
    }
  }

  return {
    url: articleUrl.toString(),
    title: article.title,
    date: article.date,
    published: publishedDate(article.date).iso,
    banner,
    ...(bannerError ? { banner_error: bannerError } : {}),
    content,
    word_count: content.split(/\s+/).filter(Boolean).length,
    fetched_at: new Date().toISOString(),
  };
}

// --- main -------------------------------------------------------------------

const all = await readJson<IndexedArticle[]>(ALL_INDEX_PATH, []);
if (all.length === 0) {
  console.error(`No ${ALL_INDEX_PATH}. Run aggregate.ts first.`);
  process.exit(1);
}

const knownFailures = await readJson<CrawlFailure[]>(CRAWL_FAILURES_PATH, []);
const failedUrls = new Set(knownFailures.map((f) => f.url));

// Index existing output once, so resume checks are O(1) instead of O(n) per article.
const existingByFile = new Map<string, Map<string, ArticleRecord>>();
const doneUrls = new Set<string>();
for (const article of all) {
  const file = monthFile(article.date);
  if (existingByFile.has(file)) continue;
  const records = await readMonth(file);
  existingByFile.set(file, new Map(records.map((r) => [r.url, r])));
  for (const record of records) doneUrls.add(record.url);
}

let articles = all;
if (opts.year !== null) articles = articles.filter((a) => publishedDate(a.date).year === opts.year);
if (opts.retryFailed) articles = articles.filter((a) => failedUrls.has(a.article_url));
articles = [...articles].sort((a, b) => a.date - b.date || a.title.localeCompare(b.title));

const pending = opts.retryFailed
  ? articles
  : articles.filter((a) => !doneUrls.has(a.article_url));
const selected = pending.slice(0, opts.limit);

console.log(`Articles in index: ${all.length}`);
console.log(`Already crawled:   ${doneUrls.size}`);
console.log(`Pending:           ${pending.length}`);
if (opts.retryFailed) console.log(`Retrying failures: ${articles.length}`);
if (selected.length === 0) {
  console.log("Nothing to do.");
  process.exit(0);
}

const store = await ImageStore.load(IMAGES_DIR, RESULTS_DIR);
await store.verify();

const limiter = new RateLimiter(opts.rps);
const started = Date.now();

const succeeded: ArticleRecord[] = [];
const succeededUrls = new Set<string>();
const failures = new Map<string, CrawlFailure>();
let crawled = 0;
let emptyBodies = 0;
let bannerless = 0;

async function checkpoint(): Promise<void> {
  if (succeeded.length === 0) return;
  const batch = succeeded.splice(0, succeeded.length);

  const byFile = new Map<string, ArticleRecord[]>();
  for (const record of batch) {
    const file = monthFile(record.date);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file)!.push(record);
  }

  for (const [file, records] of byFile) {
    let bucket = existingByFile.get(file);
    if (!bucket) {
      const existing = await readMonth(file);
      bucket = new Map(existing.map((r) => [r.url, r]));
      existingByFile.set(file, bucket);
    }
    for (const record of records) bucket.set(record.url, record);
    const ordered = [...bucket.values()].sort(
      (a, b) => a.date - b.date || a.title.localeCompare(b.title),
    );
    await writeJsonAtomic(file, ordered);
  }

  await store.save();
}

let lastCheckpoint = Date.now();

await pool(selected, opts.concurrency, async (article) => {
  const label = `${publishedDate(article.date).iso} ${article.title.slice(0, 52)}`;
  try {
    const record = await crawlArticle(article, store, limiter);
    succeeded.push(record);
    succeededUrls.add(record.url);
    crawled++;
    if (!record.content) emptyBodies++;
    if (!record.banner) bannerless++;
    console.log(
      `[${crawled}/${selected.length}] ${label} | ${record.word_count}w${record.banner ? " +banner" : ""}`,
    );
  } catch (err) {
    const message = errorMessage(err);
    failures.set(article.article_url, {
      url: article.article_url,
      title: article.title,
      error: message,
      at: new Date().toISOString(),
    });
    console.error(`FAIL ${label}\n     ${message}`);
  }

  if (Date.now() - lastCheckpoint >= 5_000) {
    lastCheckpoint = Date.now();
    await checkpoint();
  }
});

await checkpoint();

// Merge failures: keep old ones that were not retried, drop ones that succeeded.
const remaining = new Map(knownFailures.map((f) => [f.url, f]));
for (const url of failures.keys()) remaining.set(url, failures.get(url)!);
for (const url of [...doneUrls, ...succeededUrls]) {
  if (!failures.has(url)) remaining.delete(url);
}
const failureList = [...remaining.values()].sort((a, b) => a.url.localeCompare(b.url));
await writeJsonAtomic(path.join(RESULTS_DIR, "crawl_failures.json"), failureList);

const elapsed = Date.now() - started;
console.log(
  `\nCrawled ${crawled} in ${formatDuration(elapsed)} (${(crawled / Math.max(1, elapsed / 1000)).toFixed(2)}/s)`,
);
console.log(`Empty bodies:    ${emptyBodies}`);
console.log(`Without banner:   ${bannerless}`);
console.log(`Failures this run: ${failures.size}`);
console.log(`Failures on record: ${failureList.length} -> ${CRAWL_FAILURES_PATH}`);
console.log(`Images: ${JSON.stringify(store.stats)}`);
console.log(`Output: ${MARKDOWN_DIR}/<year>/<month>.json`);

if (failures.size > 0) {
  console.log(`Rerun with --retry-failed to retry ${failures.size} article(s).`);
  process.exitCode = 1;
}
