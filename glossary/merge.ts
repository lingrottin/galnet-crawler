/**
 * Merge model proposals with offline statistics, then emit a human review sheet.
 *
 * Outputs, all under results/glossary/:
 *   review.csv   one row per term, for a human to accept/reject and fix the zh
 *   terms.json   the accepted glossary, in the shape discover.ts/translate use
 *   summary.md   the decision surface: what needs attention, sorted by priority
 *
 *   node glossary/merge.ts
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR } from "../lib.ts";
import { CANDIDATES_PATH } from "./extract.ts";
import { SEED_GLOSSARY } from "./seed.ts";
import { loadAllArticles } from "./sample.ts";
import type { Candidate, MergedTerm, Proposal } from "./types.ts";

const GLOSSARY_DIR = path.join(RESULTS_DIR, "glossary");
const PROPOSALS_PATH = path.join(GLOSSARY_DIR, "proposals.json");
const TERMS_PATH = path.join(GLOSSARY_DIR, "terms.json");
const REVIEW_CSV = path.join(GLOSSARY_DIR, "review.csv");
const SUMMARY_MD = path.join(GLOSSARY_DIR, "summary.md");

const csvEscape = (v: unknown): string => {
  const s = String(v ?? "");
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
};

// --- CLI ---------------------------------------------------------------------

if (import.meta.url === `file://${process.argv[1]}`) {
  const candRaw = JSON.parse(await readFile(CANDIDATES_PATH, "utf8")) as {
    candidates: Candidate[];
  };
  const stats = new Map(candRaw.candidates.map((c) => [c.term, c]));

  // Capitalisation-based extraction cannot see lowercase jargon ("megaship",
  // "starport"). Count those case-insensitively so the review sheet shows why
  // they matter instead of implying they never occur.
  const lowerCounts = new Map<
    string,
    { articles: number; firstYear: number; lastYear: number; years: Set<number> }
  >();
  try {
    const articles = await loadAllArticles();
    for (const a of articles) {
      const year = Number(a.published.slice(0, 4));
      const haystack = `${a.title}\n${a.content}`.toLowerCase();
      const seen = new Set<string>();
      for (const seed of SEED_GLOSSARY) {
        const needle = seed.term.toLowerCase();
        if (!haystack.includes(needle)) continue;
        seen.add(seed.term);
      }
      for (const term of seen) {
        const rec = lowerCounts.get(term) ?? {
          articles: 0,
          firstYear: year,
          lastYear: year,
          years: new Set<number>(),
        };
        rec.articles++;
        rec.firstYear = Math.min(rec.firstYear, year);
        rec.lastYear = Math.max(rec.lastYear, year);
        rec.years.add(year);
        lowerCounts.set(term, rec);
      }
    }
  } catch {
    // Markdown not available; fall back to capitalised stats only.
  }

  /**
   * Normalise a term for matching: the model writes "The Federal Times" and
   * "Affiliated Counter-Terrorism unit (ACT)", while extraction stores
   * "Federal Times" (leading "The" is a stopword) and drops the parenthetical.
   */
  const normalise = (term: string): string =>
    term
      .replace(/\s*\([^)]*\)\s*$/, "")
      .replace(/^the\s+/i, "")
      // The corpus uses typographic apostrophes (Jupiter’s Wrath), the model
      // usually emits straight ones. Fold them or every possessive misses.
      .replace(/[’‘]/g, "'")
      .replace(/[.,;:]+$/, "")
      .replace(/\s+/g, " ")
      .trim()
      .toLowerCase();

  // Index candidates by normalised form so equivalent spellings find each other.
  const byNormalised = new Map<string, Candidate>();
  for (const c of candRaw.candidates) {
    const key = normalise(c.term);
    const prev = byNormalised.get(key);
    if (!prev || c.articles > prev.articles) byNormalised.set(key, c);
  }
  // Case-insensitive fallback: lowercase jargon is absent from the candidate
  // list entirely, so scan the corpus for it instead.
  const corpusText: string[] = [];
  try {
    for (const a of await loadAllArticles())
      corpusText.push(`${a.title}\n${a.content}`.toLowerCase());
  } catch {
    // no markdown available
  }
  const countInCorpus = (needle: string) => {
    const n = needle.toLowerCase();
    let articles = 0;
    for (const text of corpusText) if (text.includes(n)) articles++;
    return { articles };
  };

  /** Stats for a term, tolerating "The X" / "(ACT)" / case differences. */
  const statsFor = (term: string): Candidate | undefined => {
    const direct = stats.get(term);
    if (direct && direct.articles > 0) return direct;

    const normalised = byNormalised.get(normalise(term));
    if (normalised) return normalised;

    const lower = lowerCounts.get(term);
    if (lower) {
      return {
        term,
        articles: lower.articles,
        mentions: lower.articles,
        firstYear: lower.firstYear,
        lastYear: lower.lastYear,
        yearSpread: lower.years.size,
      } satisfies Candidate;
    }

    const corpus = countInCorpus(normalise(term));
    if (corpus.articles > 0) {
      return {
        term,
        articles: corpus.articles,
        mentions: corpus.articles,
        firstYear: 0,
        lastYear: 0,
        yearSpread: 0,
      } satisfies Candidate;
    }
    return direct;
  };

  let proposals: (Proposal & { year?: number })[] = [];
  try {
    const parsed = JSON.parse(await readFile(PROPOSALS_PATH, "utf8")) as {
      proposals: (Proposal & { year?: number })[];
    };
    proposals = parsed.proposals;
  } catch {
    console.warn(`No ${PROPOSALS_PATH} yet — merging offline candidates only.`);
  }

  // Collapse duplicates from multiple years: keep the first proposal, prefer one
  // flagged for review if any year flagged it, and union the example excerpts.
  const byTerm = new Map<string, MergedTerm>();
  for (const p of proposals) {
    // Guard against malformed rows from an older/looser producer.
    if (!p || typeof p.term !== "string" || p.term.length < 2) continue;
    if (!p.is_proper) continue;
    const key = p.term;
    const s = statsFor(key);
    const existing = byTerm.get(key);
    if (existing) {
      if (p.needs_review) existing.needs_review = true;
      if (!existing.example && p.example) existing.example = p.example;
      continue;
    }
    byTerm.set(key, {
      ...p,
      articles: s?.articles ?? 0,
      mentions: s?.mentions ?? 0,
      firstYear: s?.firstYear ?? 0,
      lastYear: s?.lastYear ?? 0,
      yearSpread: s?.yearSpread ?? 0,
      sources: ["model"],
      status: "proposed",
    });
  }

  // Fold in the settled core terms.
  for (const seed of SEED_GLOSSARY) {
    const s = statsFor(seed.term);
    const existing = byTerm.get(seed.term);
    if (existing) {
      existing.suggested_zh = seed.zh || existing.suggested_zh;
      existing.category = seed.category;
      existing.needs_review = seed.needs_review;
      existing.sources.push("seed");
      existing.rationale = existing.rationale || seed.note;
    } else {
      byTerm.set(seed.term, {
        term: seed.term,
        is_proper: true,
        category: seed.category,
        suggested_zh: seed.zh,
        rationale: seed.note,
        needs_review: seed.needs_review,
        articles: s?.articles ?? 0,
        mentions: s?.mentions ?? 0,
        firstYear: s?.firstYear ?? 0,
        lastYear: s?.lastYear ?? 0,
        yearSpread: s?.yearSpread ?? 0,
        sources: ["seed"],
        status: "proposed",
      });
    }
  }

  // Collapse "The Federal Times" into "Federal Times" when both arrived from
  // different years; keep whichever has more evidence.
  const canonical = new Map<string, MergedTerm>();
  for (const t of byTerm.values()) {
    const key = normalise(t.term);
    const existing = canonical.get(key);
    if (!existing) {
      canonical.set(key, t);
      continue;
    }
    const [keep, drop] = t.articles > existing.articles ? [t, existing] : [existing, t];
    keep.articles = Math.max(keep.articles, drop.articles);
    keep.needs_review = keep.needs_review || drop.needs_review;
    keep.sources = [...new Set([...keep.sources, ...drop.sources])];
    canonical.set(key, keep);
  }

  // A proposal with zero support in the corpus is a hallucination or a
  // mis-segmented phrase. Drop it rather than asking a human to adjudicate a
  // term that does not exist.
  let droppedUnsupported = 0;
  for (const [key, t] of canonical) {
    if (t.articles === 0 && !t.sources.includes("seed")) {
      canonical.delete(key);
      droppedUnsupported++;
    }
  }

  const terms = [...canonical.values()].sort(
    (a, b) =>
      Number(a.needs_review) - Number(b.needs_review) ||
      b.articles - a.articles ||
      a.term.localeCompare(b.term),
  );

  await mkdir(GLOSSARY_DIR, { recursive: true });
  await writeFile(
    TERMS_PATH,
    JSON.stringify({ generated_at: new Date().toISOString(), terms }, null, 2) + "\n",
    "utf8",
  );

  const header = [
    "term",
    "articles",
    "year_spread",
    "first_year",
    "last_year",
    "category",
    "suggested_zh",
    "needs_review",
    "status",
    "final_zh",
    "note",
  ];
  const rows = terms.map((t) =>
    [
      t.term,
      t.articles,
      t.yearSpread,
      t.firstYear,
      t.lastYear,
      t.category,
      t.suggested_zh,
      t.needs_review ? "yes" : "no",
      "proposed",
      "",
      t.rationale,
    ]
      .map(csvEscape)
      .join(","),
  );
  await writeFile(REVIEW_CSV, [header.join(","), ...rows].join("\n") + "\n", "utf8");

  const reviewNeeded = terms.filter((t) => t.needs_review);
  const settled = terms.filter((t) => !t.needs_review);
  const totalArticlesCovered = terms.reduce((s, t) => s + t.articles, 0);

  const md = [
    "# Glossary review sheet",
    "",
    `Generated ${new Date().toISOString().slice(0, 10)} from ${terms.length} proposed terms.`,
    "",
    `- **${settled.length}** settled (seed + confident model proposals)`,
    `- **${reviewNeeded.length}** need a human decision`,
    `- cumulative article coverage of all terms: ${totalArticlesCovered.toLocaleString()} (each article can hit several terms)`,
    "",
    "## Needs your decision",
    "",
    "| Term | Articles | Years | Suggested | Category |",
    "| --- | ---: | --- | --- | --- |",
    ...reviewNeeded
      .slice(0, 300)
      .map(
        (t) =>
          `| ${t.term} | ${t.articles} | ${t.yearSpread} | ${t.suggested_zh} | ${t.category} |`,
      ),
    "",
    "## Settled core terms",
    "",
    "| Term | Articles | Chinese | Note |",
    "| --- | ---: | --- | --- |",
    ...settled.map(
      (t) => `| ${t.term} | ${t.articles} | ${t.final_zh || t.suggested_zh} | ${t.rationale} |`,
    ),
    "",
  ].join("\n");
  await writeFile(SUMMARY_MD, md, "utf8");

  console.log(
    `Merged ${terms.length} terms (${settled.length} settled, ${reviewNeeded.length} to review)` +
      (droppedUnsupported ? `, dropped ${droppedUnsupported} with no corpus support` : ""),
  );
  console.log(`Wrote ${TERMS_PATH}`);
  console.log(`Wrote ${REVIEW_CSV}`);
  console.log(`Wrote ${SUMMARY_MD}`);
}
