/**
 * Offline candidate extraction: scan the entire corpus for capitalised phrases.
 *
 * Recall is cheap here (no API calls), so this — not the sample — is what makes
 * sure a term is not missed. The sample's job is judgment, not discovery.
 *
 * Every phrase is recorded with article count, raw mentions, and the years it
 * spans, because "appears in many articles across many years" is a far better
 * lore-term signal than raw frequency alone.
 *
 *   node glossary/extract.ts
 */
import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import { ALL_INDEX_PATH, MARKDOWN_DIR, readJson, RESULTS_DIR } from "../lib.ts";
import type { Article, Candidate } from "./types.ts";

export const CANDIDATES_PATH = path.join(RESULTS_DIR, "glossary", "candidates.json");

/** Capitalised word: "Thargoid", "HIP", "LTT", "People's", "Jin-ae". */
const isCapitalised = (t: string): boolean =>
  /^[A-Z][A-Za-z'’\-\u00c0-\u024f]*$/.test(t) || /^[A-Z]{2,}\d*$/.test(t);

/**
 * Sentence-initial / extremely common words that look like proper nouns after
 * capitalisation. Words that are BOTH lore terms and ordinary nouns (`Order`,
 * `Data`, `Power`) are deliberately NOT stopped here — the model disambiguates
 * those by reading context.
 */
const STOP = new Set(
  `The A An In It This That These Those But And However When While Since After Before As At By For
  From If On Or So To With We You I They He She There Their Our Its His Her Not No Yes Now Then Also
  More Most Many Some All One Two Three First Last Next New Old Such Only Even Just Still Both Each
  Every Other Another What Which Who Where Why How About Over Under Between During Against Into Onto
  Than Their Them His Her Meanwhile Following According Today Yesterday Tomorrow
  January February March April May June July August September October November December
  Monday Tuesday Wednesday Thursday Friday Saturday Sunday`.split(/\s+/),
);

/** Lowercase connectors allowed inside a proper-noun phrase. */
const CONNECT = /^(of|the|de|and|for|on|in|von|del|la)$/;

const clean = (t: string): string =>
  t.replace(/^[^A-Za-z0-9]+/, "").replace(/[^A-Za-z0-9'’\-]+$/, "");

/**
 * True when a raw token ends a clause (":", ".", ",", ";" ...).
 *
 * Without this, "Galactic News: Weekly Conflict Report" collapsed into the
 * non-existent phrase "Galactic News Weekly", because the colon was stripped
 * before the phrase was grown.
 */
const endsClause = (t: string): boolean => /[:;,.!?]["'”’)\]]?$/.test(t);

/**
 * Extract capitalised phrases from an arbitrary text, returning each phrase once
 * per article (so "articles" counts documents, not occurrences).
 */
function phrasesIn(text: string, sink: Map<string, number>): void {
  for (const line of text.split("\n")) {
    const raw = line.split(/\s+/).filter(Boolean);
    const tokens = raw.map(clean);
    let i = 0;
    while (i < tokens.length) {
      if (!tokens[i] || !isCapitalised(tokens[i]) || STOP.has(tokens[i])) {
        i++;
        continue;
      }
      const seq: string[] = [tokens[i]];
      let j = i + 1;
      // A phrase cannot cross clause punctuation that ended token j-1.
      while (j < tokens.length && seq.length < 5 && tokens[j] && !endsClause(raw[j - 1] ?? "")) {
        if (isCapitalised(tokens[j]) && !STOP.has(tokens[j])) {
          seq.push(tokens[j]);
          j++;
          continue;
        }
        if (CONNECT.test(tokens[j]) && j + 1 < tokens.length && isCapitalised(tokens[j + 1])) {
          seq.push(tokens[j], tokens[j + 1]);
          j += 2;
          continue;
        }
        break;
      }
      for (let len = 1; len <= seq.length; len++) {
        const phrase = seq.slice(0, len).join(" ");
        sink.set(phrase, (sink.get(phrase) ?? 0) + 1);
      }
      i = j;
    }
  }
}

export function extractCandidates(articles: Article[]): Candidate[] {
  // phrase -> set of article urls, plus mention counts and year data
  const mentionsByArticle = new Map<string, number>();
  const yearsByPhrase = new Map<string, Map<number, number>>();

  for (const article of articles) {
    const year = Number(article.published.slice(0, 4));
    const seenInArticle = new Map<string, number>();

    // Titles matter: "Community Goal" appears in 147 titles and 0 bodies, and
    // title-only terms are still terminology the translation must be consistent about.
    phrasesIn(article.content, seenInArticle);
    phrasesIn(article.title, seenInArticle);

    for (const [phrase, count] of seenInArticle) {
      mentionsByArticle.set(phrase, (mentionsByArticle.get(phrase) ?? 0) + count);
      if (!yearsByPhrase.has(phrase)) yearsByPhrase.set(phrase, new Map());
      const byYear = yearsByPhrase.get(phrase)!;
      byYear.set(year, (byYear.get(year) ?? 0) + 1);
    }
  }

  const out: Candidate[] = [];
  for (const [term, mentions] of mentionsByArticle) {
    const byYear = yearsByPhrase.get(term)!;
    const years = [...byYear.keys()].sort((a, b) => a - b);
    const articles_count = [...byYear.values()].reduce((s, n) => s + n, 0);
    out.push({
      term,
      articles: articles_count,
      mentions,
      firstYear: years[0],
      lastYear: years[years.length - 1],
      yearSpread: years.length,
    });
  }
  return out.sort((a, b) => b.articles - a.articles || a.term.localeCompare(b.term));
}

// --- CLI ---------------------------------------------------------------------

if (import.meta.url === `file://${process.argv[1]}`) {
  const articles: Article[] = [];
  const years = (await readdir(MARKDOWN_DIR)).filter((d) => /^\d{4}$/.test(d)).sort();
  for (const year of years) {
    const dir = path.join(MARKDOWN_DIR, year);
    for (const file of (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()) {
      articles.push(...JSON.parse(await readFile(path.join(dir, file), "utf8")));
    }
  }

  const candidates = extractCandidates(articles);
  await (
    await import("node:fs/promises")
  ).mkdir(path.dirname(CANDIDATES_PATH), { recursive: true });
  await (
    await import("node:fs/promises")
  ).writeFile(
    CANDIDATES_PATH,
    JSON.stringify(
      { generated_at: new Date().toISOString(), articles: articles.length, candidates },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  const counts = {
    total: candidates.length,
    atLeast2: candidates.filter((c) => c.articles >= 2).length,
    atLeast5: candidates.filter((c) => c.articles >= 5).length,
    atLeast10: candidates.filter((c) => c.articles >= 10).length,
    crossYear: candidates.filter((c) => c.yearSpread >= 2).length,
  };
  console.log(
    `Scanned ${articles.length} articles -> ${counts.total.toLocaleString()} distinct phrases`,
  );
  console.log(counts);
  console.log(`Wrote ${CANDIDATES_PATH}`);
  void ALL_INDEX_PATH;
  void readJson;
}
