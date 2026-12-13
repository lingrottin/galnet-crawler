#!/usr/bin/env node
/**
 * Step 1b: download every referenced image, de-duplicating by URL first and by
 * SHA-256 content hash second, then (re)write results/image_map.json.
 *
 * Input URLs come from:
 *   - results/all.json          banner fields
 *   - results/markdown/**       image maps recorded by page.ts (inline images)
 *   - results/image_map.json    anything already known (resume / verify)
 *
 *   node images.ts [--concurrency 4] [--rps 3] [--retries 5] [--verify-only]
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { ImageStore } from "./imagestore.ts";
import {
  ALL_INDEX_PATH,
  IMAGE_MAP_PATH,
  IMAGES_DIR,
  MARKDOWN_DIR,
  RESULTS_DIR,
  RateLimiter,
  errorMessage,
  formatDuration,
  loadIndexEntries,
  pool,
  readJson,
} from "./lib.ts";

interface IndexedArticle {
  title: string;
  date: number;
  banner: string | null;
  article_url: string;
  published: string;
  year: number;
}

interface MarkdownRecord {
  url: string;
  banner: string | null;
  images?: Record<string, string>;
}

function parseArgs(argv: string[]) {
  const opts = { concurrency: 4, rps: 3, retries: 5, verifyOnly: false };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    const value = () => argv[++i];
    if (arg === "--concurrency") opts.concurrency = Number(value());
    else if (arg === "--rps") opts.rps = Number(value());
    else if (arg === "--retries") opts.retries = Number(value());
    else if (arg === "--verify-only") opts.verifyOnly = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return opts;
}

const opts = parseArgs(process.argv.slice(2));

async function collectMarkdownImageUrls(): Promise<string[]> {
  const urls: string[] = [];
  let yearDirs: string[];
  try {
    yearDirs = (await readdir(MARKDOWN_DIR)).filter((d) => /^\d{4}$/.test(d));
  } catch {
    return urls;
  }
  for (const year of yearDirs.sort()) {
    const dir = path.join(MARKDOWN_DIR, year);
    for (const file of (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()) {
      const records = JSON.parse(await readFile(path.join(dir, file), "utf8")) as MarkdownRecord[];
      for (const record of records) {
        for (const url of Object.keys(record.images ?? {})) urls.push(url);
        // A banner stored as a raw URL means an older/partial run; refresh it too.
        if (record.banner && /^https?:/.test(record.banner)) urls.push(record.banner);
      }
    }
  }
  return urls;
}

const store = await ImageStore.load(IMAGES_DIR, RESULTS_DIR);
const dropped = await store.verify();
if (dropped > 0) console.log(`Dropped ${dropped} map entries with missing files`);

if (opts.verifyOnly) {
  await store.save();
  console.log("Image store:", store.stats);
  process.exit(0);
}

const alreadyMapped = new Set(
  Object.keys(await readJson<Record<string, string>>(IMAGE_MAP_PATH, {})),
);
const indexed = await readJson<IndexedArticle[]>(ALL_INDEX_PATH, []);
if (indexed.length === 0) {
  const rows = await loadIndexEntries();
  console.log(`No ${ALL_INDEX_PATH}; falling back to ${rows.length} index rows`);
}

const bannerUrls = indexed
  .map((a) => a.banner)
  .filter((u): u is string => typeof u === "string" && u.length > 0);
const markdownUrls = await collectMarkdownImageUrls();

const urlSet = new Set<string>([...bannerUrls, ...markdownUrls, ...alreadyMapped]);
const urls = [...urlSet].sort();
const missing = urls.filter((url) => store.hashOf(url) === undefined);
const missingSet = new Set(missing);

console.log(`Banner URLs:      ${new Set(bannerUrls).size}`);
console.log(`Markdown URLs:    ${new Set(markdownUrls).size}`);
console.log(`Total unique URLs: ${urls.length}`);
console.log(`Already stored:    ${urls.length - missing.length}`);
console.log(`To download:       ${missing.length}`);

const limiter = new RateLimiter(opts.rps);
const started = Date.now();
let done = 0;
let failed = 0;
let lastSave = Date.now();

const results = await pool(urls, opts.concurrency, async (url) => {
  try {
    if (missingSet.has(url)) await store.ensure(url, limiter, opts.retries);
    done++;
    if (done % 25 === 0 || Date.now() - lastSave > 5_000) {
      await store.save();
      lastSave = Date.now();
    }
    return true;
  } catch (err) {
    failed++;
    console.error(`FAIL ${url}\n     ${errorMessage(err)}`);
    return false;
  }
});

await store.save();

const stats = store.stats;
const totalBannerUrls = new Set(bannerUrls).size;
const bannerHashes = new Set(
  bannerUrls.map((url) => store.hashOf(url)).filter((h): h is string => h !== undefined),
);

console.log(`\nDownloaded in ${formatDuration(Date.now() - started)}`);
console.log(`URL -> hash entries:   ${stats.urls}`);
console.log(`Unique image files:    ${stats.files} (${(stats.bytes / 1e6).toFixed(1)} MB)`);
console.log(
  `URL-level duplicates:  ${(stats.urls / Math.max(1, stats.files)).toFixed(2)} URLs per file`,
);
console.log(`Banners: ${totalBannerUrls} URLs -> ${bannerHashes.size} distinct images`);
console.log(`Failed URLs:           ${failed}`);
console.log(`Wrote ${IMAGE_MAP_PATH}, ${path.join(RESULTS_DIR, "image_files.json")}`);

if (failed > 0) {
  console.log(`Rerun the command to retry the ${failed} failure(s) — successful ones are skipped.`);
  process.exitCode = 1;
}
