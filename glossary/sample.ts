/**
 * Stratified sample of articles for the model to read.
 *
 * 25 articles per year, chosen in chronological order within the year so that
 * lore introduced mid-year (a new Thargoid threat, a new faction) still shows
 * up. The sample is for JUDGMENT — deciding what deserves a fixed translation —
 * not for discovery; extract.ts handles recall over the whole corpus.
 *
 *   node glossary/sample.ts [--per-year 25] [--seed 1]
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { MARKDOWN_DIR, RESULTS_DIR, publishedDate } from "../lib.ts";
import type { Article } from "./types.ts";

export const SAMPLE_PATH = path.join(RESULTS_DIR, "glossary", "sample.json");

/** Deterministic PRNG so the sample is reproducible (mulberry32). */
function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

function shuffled<T>(items: T[], rand: () => number): T[] {
  const out = [...items];
  for (let i = out.length - 1; i > 0; i--) {
    const j = Math.floor(rand() * (i + 1));
    [out[i], out[j]] = [out[j], out[i]];
  }
  return out;
}

export interface SampleGroup {
  year: number;
  /** Articles ordered by publication date. */
  articles: Article[];
}

export async function loadAllArticles(): Promise<Article[]> {
  const articles: Article[] = [];
  const years = (await readdir(MARKDOWN_DIR)).filter((d) => /^\d{4}$/.test(d)).sort();
  for (const year of years) {
    const dir = path.join(MARKDOWN_DIR, year);
    for (const file of (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()) {
      articles.push(...JSON.parse(await readFile(path.join(dir, file), "utf8")));
    }
  }
  return articles;
}

export function buildSample(articles: Article[], perYear: number, seed: number): SampleGroup[] {
  const rand = rng(seed);
  const byYear = new Map<number, Article[]>();
  for (const a of articles) {
    const y = Number(a.published.slice(0, 4));
    if (!byYear.has(y)) byYear.set(y, []);
    byYear.get(y)!.push(a);
  }

  const groups: SampleGroup[] = [];
  for (const [year, list] of [...byYear].sort((a, b) => a[0] - b[0])) {
    const ordered = [...list].sort((a, b) => a.date - b.date || a.title.localeCompare(b.title));
    // Split the year into `perYear` contiguous slices, one pick from each.
    // This guarantees even coverage of Jan..Dec instead of a random cluster,
    // so a term introduced in 3308-09 cannot be crowded out by 3308-01.
    const picked: Article[] = [];
    for (let slot = 0; slot < perYear; slot++) {
      const start = Math.floor((slot * ordered.length) / perYear);
      const end = Math.floor(((slot + 1) * ordered.length) / perYear);
      const window = ordered.slice(start, Math.max(start + 1, end));
      if (window.length === 0) continue;
      picked.push(window[Math.floor(rand() * window.length)]);
    }
    picked.sort((a, b) => a.date - b.date);
    groups.push({ year, articles: picked });
  }
  return groups;
}

// --- CLI ---------------------------------------------------------------------

if (import.meta.url === `file://${process.argv[1]}`) {
  const argOf = (name: string, fallback: number): number => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? Number(process.argv[i + 1]) : fallback;
  };
  const perYear = argOf("--per-year", 25);
  const seed = argOf("--seed", 1);

  const all = await loadAllArticles();
  const groups = buildSample(all, perYear, seed);

  await mkdir(path.dirname(SAMPLE_PATH), { recursive: true });
  await writeFile(
    SAMPLE_PATH,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        per_year: perYear,
        seed,
        total_articles: all.length,
        sampled: groups.reduce((s, g) => s + g.articles.length, 0),
        groups: groups.map((g) => ({
          year: g.year,
          articles: g.articles.map((a) => ({
            published: a.published,
            title: a.title,
            url: a.url,
            content: a.content,
          })),
        })),
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  const sampled = groups.reduce((s, g) => s + g.articles.length, 0);
  console.log(`Sampled ${sampled} articles from ${all.length} (${perYear}/year, seed ${seed})`);
  for (const g of groups) {
    const first = g.articles[0]?.published;
    const last = g.articles.at(-1)?.published;
    console.log(
      `  ${g.year}: ${String(g.articles.length).padStart(2)} articles, ${first} .. ${last}`,
    );
  }
  console.log(`Wrote ${SAMPLE_PATH}`);
}
