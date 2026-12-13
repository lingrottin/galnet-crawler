#!/usr/bin/env node
/**
 * Step 2: list every article that has no banner image.
 *
 * GalNet article bodies never contain images, so the listing banner is the only
 * artwork an article can have; "no images" means "no banner".
 *
 * Writes results/no-images.json and results/no-images.md.
 * Requires page.ts to have crawled the articles (uses results/markdown/**).
 *
 *   node no_images.ts
 */
import { readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import {
  ALL_INDEX_PATH,
  IMAGES_DIR,
  MARKDOWN_DIR,
  NO_IMAGES_JSON,
  NO_IMAGES_MD,
  publishedDate,
  readJson,
  writeJsonAtomic,
} from "./lib.ts";

interface IndexedArticle {
  title: string;
  date: number;
  banner: string | null;
  article_url: string;
  published: string;
  year: number;
}

interface CrawledRecord {
  url: string;
  title: string;
  date: number;
  published: string;
  banner: string | null;
}

interface NoImageRow {
  title: string;
  url: string;
  published: string;
  year: number;
}

async function collectMarkdownRecords(): Promise<CrawledRecord[]> {
  const records: CrawledRecord[] = [];
  let years: string[];
  try {
    years = (await readdir(MARKDOWN_DIR)).filter((d) => /^\d{4}$/.test(d));
  } catch {
    return records;
  }
  for (const year of years.sort()) {
    for (const file of (await readdir(path.join(MARKDOWN_DIR, year)))
      .filter((f) => f.endsWith(".json"))
      .sort()) {
      records.push(
        ...(JSON.parse(
          await readFile(path.join(MARKDOWN_DIR, year, file), "utf8"),
        ) as CrawledRecord[]),
      );
    }
  }
  return records;
}

const markdown = await collectMarkdownRecords();
const indexed = await readJson<IndexedArticle[]>(ALL_INDEX_PATH, []);

let rows: NoImageRow[];
let scope: string;

if (markdown.length > 0) {
  scope = `crawled bodies (${markdown.length} records)`;
  rows = markdown
    .filter((r) => !r.banner)
    .map((r) => ({
      title: r.title,
      url: r.url,
      published: r.published ?? publishedDate(r.date).iso,
      year: publishedDate(r.date).year,
    }));
} else {
  scope = `listing index only (${indexed.length} records, no bodies crawled yet)`;
  rows = indexed
    .filter((a) => !a.banner)
    .map((a) => ({
      title: a.title,
      url: a.article_url,
      published: a.published ?? publishedDate(a.date).iso,
      year: publishedDate(a.date).year,
    }));
  console.warn(
    "Warning: no crawled articles found — falling back to the listing index.\n" +
      "         Run page.ts first so the list reflects the final banner hashes.",
  );
}

rows.sort((a, b) => a.published.localeCompare(b.published) || a.title.localeCompare(b.title));

await writeJsonAtomic(NO_IMAGES_JSON, rows);

const byYear = new Map<number, number>();
for (const row of rows) byYear.set(row.year, (byYear.get(row.year) ?? 0) + 1);

const lines: string[] = [
  "# GalNet articles without images",
  "",
  `Generated from ${scope}.`,
  "",
  `**${rows.length}** articles have no banner image.`,
  "",
  "| Year | Count |",
  "| ---: | ----: |",
  ...[...byYear.entries()]
    .sort(([a], [b]) => a - b)
    .map(([year, count]) => `| ${year} | ${count} |`),
  "",
  "| Published | Title | Link |",
  "| --- | --- | --- |",
  ...rows.map((r) => `| ${r.published} | ${r.title.replace(/\|/g, "\\|")} | <${r.url}> |`),
  "",
];

await writeJsonAtomic(NO_IMAGES_JSON, rows);
await writeFile(NO_IMAGES_MD, lines.join("\n"), "utf8");

console.log(`Source:      ${scope}`);
console.log(`No-image articles: ${rows.length}`);
for (const [year, count] of [...byYear.entries()].sort(([a], [b]) => a - b)) {
  console.log(`  ${year}: ${count}`);
}
console.log(`Wrote ${NO_IMAGES_JSON} and ${NO_IMAGES_MD}`);
console.log(`Image store: ${IMAGES_DIR}`);
