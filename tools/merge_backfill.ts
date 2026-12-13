/**
 * Merge a backfill output file into the per-month archives.
 *
 * `page.ts` writes results/markdown/<year>/<month>.json keyed by URL, and the
 * translator reads that tree. Backfilled articles come from a separate file, so
 * they have to join the same structure before translation can see them.
 *
 * Existing records are never removed: a URL already present is left alone,
 * because the archive copy is the one the corpus was built from and this run
 * only supplies what was missing.
 *
 *   node tools/merge_backfill.ts --in backfill.json
 */
import path from "node:path";
import { MARKDOWN_DIR, publishedDate, readJson, writeJsonAtomic } from "../lib.ts";

const argOf = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? (process.argv[i + 1] ?? fallback) : fallback;
};

const IN = path.resolve(argOf("--in", "backfill.json"));

interface Record {
  url: string;
  title: string;
  date: number;
  published: string;
  banner: string | null;
  content: string;
  word_count: number;
}

const incoming = await readJson<Record[]>(IN, []);
if (incoming.length === 0) {
  console.error(`No records in ${IN}`);
  process.exit(1);
}

const pad2 = (n: number): string => String(n).padStart(2, "0");

const byFile = new Map<string, Record[]>();
for (const r of incoming) {
  const p = publishedDate(r.date);
  const file = path.join(MARKDOWN_DIR, String(p.year), `${pad2(p.month)}.json`);
  if (!byFile.has(file)) byFile.set(file, []);
  byFile.get(file)!.push(r);
}

let added = 0;
let kept = 0;

for (const [file, records] of byFile) {
  const existing = await readJson<Record[]>(file, []);
  const byUrl = new Map(existing.map((r) => [r.url, r]));

  for (const record of records) {
    if (byUrl.has(record.url)) {
      kept++;
      continue;
    }
    byUrl.set(record.url, record);
    added++;
  }

  const ordered = [...byUrl.values()].sort(
    (a, b) => a.date - b.date || a.title.localeCompare(b.title),
  );
  await writeJsonAtomic(file, ordered);
  console.log(`${path.relative(process.cwd(), file)}: ${existing.length} -> ${ordered.length}`);
}

console.log(`\nadded ${added}, already present ${kept}`);
