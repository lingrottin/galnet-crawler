/**
 * Report on the crawled archive: coverage, banner hashes, duplicates and any
 * fields the current schema no longer produces.
 *
 *   node tools/audit.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";

const OBSOLETE = ["images", "image_count", "body"];

let files = 0;
let recs = 0;
let emptyBodies = 0;
let withBanner = 0;
let withoutBanner = 0;
let bannerErrors = 0;
let obsoleteFields = 0;
let dupes = 0;
let words = 0;

const seen = new Set<string>();
const banners = new Set<string>();

const years = readdirSync("results/markdown")
  .filter((d) => /^\d{4}$/.test(d))
  .sort();
for (const year of years) {
  for (const file of readdirSync(path.join("results/markdown", year))
    .filter((f) => f.endsWith(".json"))
    .sort()) {
    const rows = JSON.parse(readFileSync(path.join("results/markdown", year, file), "utf8"));
    files++;
    for (const r of rows) {
      recs++;
      words += r.word_count ?? 0;
      if (!r.content.trim()) emptyBodies++;
      if (r.banner) {
        withBanner++;
        banners.add(r.banner);
      } else withoutBanner++;
      if (r.banner_error) bannerErrors++;
      for (const key of OBSOLETE) if (key in r) obsoleteFields++;
      if (seen.has(r.url)) dupes++;
      else seen.add(r.url);
    }
  }
}

console.log({
  years: years.length,
  files,
  recs,
  emptyBodies,
  withBanner,
  withoutBanner,
  distinctBannerHashes: banners.size,
  bannerErrors,
  obsoleteFields,
  dupes,
  totalWords: words,
});
