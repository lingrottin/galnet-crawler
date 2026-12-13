#!/usr/bin/env node
/**
 * Step 1a: merge results/<year>.json into a single, date-sorted results/all.json
 * and report duplicates / data-quality problems.
 *
 *   node aggregate.ts [--check]
 */
import { existsSync } from "node:fs";
import {
  ALL_INDEX_PATH,
  RESULTS_DIR,
  loadIndexEntries,
  publishedDate,
  readJson,
  writeJsonAtomic,
} from "./lib.ts";

interface ArticleRecord {
  title: string;
  date: number;
  banner: string | null;
  article_url: string;
  year: number;
  published: string;
  source_year: number;
}

const args = new Set(process.argv.slice(2));

if (!existsSync(RESULTS_DIR)) {
  console.error(`No ${RESULTS_DIR}/ directory — run years_index.ts first.`);
  process.exit(1);
}

const entries = await loadIndexEntries();
console.log(`Loaded ${entries.length} entries from ${RESULTS_DIR}/`);

const byUrl = new Map<string, ArticleRecord>();
const dupWithinYear: string[] = [];

for (const entry of entries) {
  const published = publishedDate(entry.date).iso;
  if (byUrl.has(entry.article_url)) {
    dupWithinYear.push(entry.article_url);
    continue;
  }
  byUrl.set(entry.article_url, {
    title: entry.title,
    date: entry.date,
    banner: entry.banner,
    article_url: entry.article_url,
    year: publishedDate(entry.date).year,
    published,
    source_year: entry.year,
  });
}

const articles = [...byUrl.values()].sort(
  (a, b) => a.date - b.date || a.title.localeCompare(b.title),
);

const missingBanner = articles.filter((a) => !a.banner).length;
const crossYear = articles.filter((a) => a.year !== a.source_year);

console.log(`Unique articles:      ${articles.length}`);
console.log(`Duplicate URLs:       ${dupWithinYear.length}`);
console.log(`Missing banner:       ${missingBanner}`);
console.log(`Cross-year boundary:  ${crossYear.length} (listing year != published year, expected)`);
console.log(
  `Date range:           ${articles[0]?.published ?? "-"} .. ${articles.at(-1)?.published ?? "-"}`,
);

if (args.has("--check")) {
  const existing = await readJson<ArticleRecord[]>(ALL_INDEX_PATH, []);
  console.log(`Existing ${ALL_INDEX_PATH}: ${existing.length} entries`);
} else {
  await writeJsonAtomic(ALL_INDEX_PATH, articles);
  console.log(`Wrote ${ALL_INDEX_PATH}`);
}

if (dupWithinYear.length > 0) {
  console.log("Duplicate URLs (deduped):");
  for (const url of dupWithinYear.slice(0, 20)) console.log(`  ${url}`);
  if (dupWithinYear.length > 20) console.log(`  ... ${dupWithinYear.length - 20} more`);
}
