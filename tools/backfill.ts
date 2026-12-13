/**
 * Backfill the articles the year listing could not deliver.
 *
 * The original crawl asked Frontier for a whole year at a time. That listing
 * silently caps its result set and ignores `sort=asc`, so 3301 came back
 * newest-first and truncated at 16 February — every January article and the
 * first half of February never entered the archive. Asking for a narrow window
 * instead returns the complete set (verified: 99 articles for Jan 1–Feb 28,
 * against 25 in the archive).
 *
 * This script does not touch the existing corpus. It reads a list of missing
 * URLs, fetches each one, and writes the results to a separate file for the
 * import step to merge.
 *
 *   node tools/backfill.ts --missing missing.json --out backfill.json
 *
 * Deliberately reuses `page.ts`'s extraction path rather than reimplementing
 * it: the stored bodies are what the translator and the site already expect,
 * and a second extractor would drift from the first.
 */
import { writeFile } from "node:fs/promises";
import path from "node:path";
import { parseHTML } from "linkedom";
import { ImageStore } from "../imagestore.ts";
import { renderBody } from "../render.ts";
import {
  IMAGES_DIR,
  RESULTS_DIR,
  RateLimiter,
  errorMessage,
  httpGet,
  pool,
  publishedDate,
  readJson,
  withRetry,
  writeJsonAtomic,
} from "../lib.ts";

const ARTICLE_SELECTOR = "div.v-news-galnet-article div.v-news-galnet-article__body";

interface MissingItem {
  slug: string;
  /** e.g. "15 January 3301", as the listing renders it. */
  date: string;
}

interface Backfilled {
  url: string;
  title: string;
  date: number;
  published: string;
  banner: string | null;
  banner_error?: string;
  content: string;
  word_count: number;
  fetched_at: string;
}

const argOf = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
};

const MISSING = path.resolve(argOf("--missing", "missing-q1.json"));
const OUT = path.resolve(argOf("--out", "backfill.json"));
const CONCURRENCY = Number(argOf("--concurrency", "4"));
const RPS = Number(argOf("--rps", "3"));
const RETRIES = Number(argOf("--retries", "5"));

const MONTHS = [
  "January",
  "February",
  "March",
  "April",
  "May",
  "June",
  "July",
  "August",
  "September",
  "October",
  "November",
  "December",
];

/**
 * Parse "15 January 3301" to a UTC timestamp.
 *
 * The listing's `datetime` attribute is a human string, not ISO. Parsing it with
 * `Date.parse` would go through the host's locale rules for an ambiguous format,
 * so the parts are read explicitly.
 */
function parseListingDate(text: string): number {
  const m = /^(\d{1,2})\s+([A-Za-z]+)\s+(\d{4})$/.exec(text.trim());
  if (!m) throw new Error(`unparsable date: ${text}`);
  const [, day, monthName, year] = m;
  const month = MONTHS.indexOf(monthName!);
  if (month < 0) throw new Error(`unknown month: ${monthName}`);
  return Date.UTC(Number(year), month, Number(day));
}

const missing = await readJson<MissingItem[]>(MISSING, []);
if (missing.length === 0) {
  console.error(`No items in ${MISSING}`);
  process.exit(1);
}
console.log(`Backfilling ${missing.length} article(s) from ${MISSING}`);

const store = await ImageStore.load(IMAGES_DIR, RESULTS_DIR);
await store.verify();

const limiter = new RateLimiter(RPS);
const started = Date.now();
const done: Backfilled[] = [];
const failures: { url: string; error: string }[] = [];

await pool(missing, CONCURRENCY, async (item) => {
  const url = `https://www.elitedangerous.com/news/galnet/${item.slug}`;
  try {
    const { bytes } = await withRetry(
      () => httpGet(url, limiter, { timeoutMs: 45_000 }),
      {
        attempts: RETRIES,
        onRetry: (err, attempt, delay) =>
          console.warn(`  retry ${attempt} in ${delay}ms for ${item.slug}: ${errorMessage(err)}`),
      },
    );

    const { document } = parseHTML(bytes.toString("utf8"));
    const body = document.querySelector(ARTICLE_SELECTOR);
    if (!body) throw new Error(`body not found for selector "${ARTICLE_SELECTOR}"`);

    const title = document.querySelector("div.v-news-galnet-article h1")?.textContent?.trim();
    if (!title) throw new Error("title not found");

    const content = renderBody(body as unknown as Element);

    // The banner is the article page's masthead, at the listing's 1280px width.
    // Nothing else on the record needs it, but the site's image_key does.
    let banner: string | null = null;
    let bannerError: string | undefined;
    const masthead = document.querySelector("div.v-news-galnet-article__masthead img");
    const src = masthead?.getAttribute("src");
    if (src) {
      try {
        banner = await store.ensure(src, limiter, RETRIES);
      } catch (err) {
        bannerError = errorMessage(err);
        console.warn(`  banner unavailable: ${item.slug}`);
      }
    }

    const date = parseListingDate(item.date);
    done.push({
      url,
      title,
      date,
      published: publishedDate(date).iso,
      banner,
      ...(bannerError ? { banner_error: bannerError } : {}),
      content,
      word_count: content.split(/\s+/).filter(Boolean).length,
      fetched_at: new Date().toISOString(),
    });
    console.log(`ok   ${publishedDate(date).iso} ${title.slice(0, 58)}`);
  } catch (err) {
    failures.push({ url, error: errorMessage(err) });
    console.error(`FAIL ${item.slug}: ${errorMessage(err)}`);
  }
});

await store.save();
done.sort((a, b) => a.date - b.date || a.title.localeCompare(b.title));
await writeJsonAtomic(OUT, done);

const secs = ((Date.now() - started) / 1000).toFixed(0);
console.log(`\nbackfilled ${done.length}, failed ${failures.length} in ${secs}s -> ${OUT}`);
if (failures.length) {
  console.log("failures:");
  for (const f of failures) console.log(`  ${f.url}  ${f.error}`);
  process.exitCode = 1;
}
