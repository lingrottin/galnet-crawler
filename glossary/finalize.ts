/**
 * Turn the human review export into the glossary the translator consumes.
 *
 * Input:  glossary-review.json  (from results/glossary/review.html)
 *         results/glossary/terms.json  (for year spread / first-seen data)
 * Output: results/glossary/terms-final.json
 *
 *   node glossary/finalize.ts [--review path]
 *
 * Only accepted terms enter the glossary. Rejected ones are dropped, pending
 * ones are reported so nothing is silently lost.
 */
import { readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR } from "../lib.ts";
import { RENAMES, KNOWN_SEPARATE, applyReplaces } from "./rules.ts";
import { SHIPS, SHIP_SUPERSEDES, shipTerms } from "./ships.ts";

const GLOSSARY_DIR = path.join(RESULTS_DIR, "glossary");
const TERMS_PATH = path.join(GLOSSARY_DIR, "terms.json");
const OUT_PATH = path.join(GLOSSARY_DIR, "terms-final.json");

interface Decision {
  term: string;
  category: string;
  articles: number;
  status: "accepted" | "rejected" | "pending";
  final_zh: string | null;
  suggested_zh: string;
  seed: boolean;
}

interface ReviewFile {
  generated_at: string;
  total_terms: number;
  accepted: number;
  rejected: number;
  pending: number;
  glossary: Record<string, string>;
  decisions: Decision[];
}

interface KnownTerm {
  term: string;
  articles: number;
  yearSpread: number;
  firstYear: number;
  lastYear: number;
}

export interface FinalTerm {
  term: string;
  zh: string;
  category: string;
  articles: number;
  yearSpread: number;
  firstYear: number;
  lastYear: number;
  /** Other accepted spellings that map to the same Chinese term. */
  aliases: string[];
}

const argOf = (name: string, fallback: string): string => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? process.argv[i + 1] : fallback;
};

/** Fold typographic apostrophes and trailing plurals so variants group. */
const variantKey = (term: string): string =>
  term.replace(/[’‘]/g, "'").toLowerCase().replace(/\s+/g, " ").trim();

const pluralKey = (term: string): string => {
  const k = variantKey(term);
  if (k.endsWith("ies")) return k.slice(0, -3) + "y";
  if (k.endsWith("es") && /(?:s|x|z|ch|sh)es$/.test(k)) return k.slice(0, -2);
  if (k.endsWith("s") && !k.endsWith("ss")) return k.slice(0, -1);
  return k;
};

const strict = process.argv.includes("--strict");
const reviewPath = argOf("--review", "glossary-review.json");
const review = JSON.parse(await readFile(reviewPath, "utf8")) as ReviewFile;
const known = JSON.parse(await readFile(TERMS_PATH, "utf8")) as { terms: KnownTerm[] };
const knownByTerm = new Map(known.terms.map((t) => [t.term, t]));

if (strict) {
  // Treat undecided entries as "not worth fixing". They stay listed in the output
  // so nothing is lost, but they do not enter the glossary the translator uses.
  for (const d of review.decisions) if (d.status === "pending") d.status = "rejected";
}

const accepted = review.decisions.filter((d) => d.status === "accepted");
const rejected = review.decisions.filter((d) => d.status === "rejected");
const pending = review.decisions.filter((d) => d.status === "pending");

// --- group accepted spellings that resolve to the same Chinese term ----------
const groups = new Map<string, Decision[]>();
for (const d of accepted) {
  const zh = (d.final_zh ?? "").trim() || (d.suggested_zh ?? "").trim();
  if (!zh) continue;
  const key = `${d.category}::${zh}::${pluralKey(d.term)}`;
  if (!groups.has(key)) groups.set(key, []);
  groups.get(key)!.push(d);
}

const renameByTerm = new Map(RENAMES.map((r) => [r.term, r]));
const renameLog: string[] = [];

const terms: FinalTerm[] = [];
for (const [, members] of groups) {
  // Prefer the singular / most-seen spelling as the head term.
  const sorted = [...members].sort(
    (a, b) => b.articles - a.articles || a.term.length - b.term.length,
  );
  const head = sorted[0];
  const info = knownByTerm.get(head.term);
  let zh = (head.final_zh ?? "").trim() || (head.suggested_zh ?? "").trim();

  // Rules first, then substring normalisation, so a rename to 塔族 does not get
  // re-expanded by an unrelated 塔族 replace rule.
  const rename = renameByTerm.get(head.term);
  if (rename) {
    if (zh !== rename.zh) {
      renameLog.push(`${head.term}: ${zh} → ${rename.zh}  (${rename.reason.split(":")[0]})`);
      zh = rename.zh;
    }
  }
  const replaced = applyReplaces(zh, head.category);
  if (replaced.applied.length) {
    renameLog.push(`${head.term}: ${zh} → ${replaced.zh}  (${replaced.applied.join(", ")})`);
    zh = replaced.zh;
  }

  terms.push({
    term: head.term,
    zh,
    category: head.category,
    articles: info?.articles ?? head.articles,
    yearSpread: info?.yearSpread ?? 0,
    firstYear: info?.firstYear ?? 0,
    lastYear: info?.lastYear ?? 0,
    aliases: sorted.slice(1).map((s) => s.term),
  });
}

// The reviewer supplied the authoritative ship list, so ship CLASS entries from
// the review are replaced wholesale (not merely renamed): the model had
// mis-derived some of them, and marks need a consistent prefix form.
//
// Detection is by English name, not by Chinese suffix: stale renderings end in
// all sorts of ways (响尾蛇探索者, 11 型勘探者), so suffix-matching missed them
// and left duplicates behind.
const shipNames = new Set<string>();
for (const s of SHIPS) {
  shipNames.add(s.en.toLowerCase());
  for (const a of s.aliases ?? []) shipNames.add(a.toLowerCase());
}

/**
 * Named individual vessels keep their own entries and are not ship classes:
 * they are rendered …号 and refer to one hull in the lore, not a model line.
 */
const NAMED_VESSELS = new Set([
  "proteus",
  "starship one",
  "alexandria",
  "bright sentinel",
  "dedicant",
  "hesperus",
  "kingfisher",
  "testament",
  "chariot of rhea",
  "perdition",
]);

/**
 * Titan is not a ship class and not one vessel: it is the designation for the
 * Thargoid motherships (52 articles from 3309), and the same string also covers
 * a station, an NVIDIA card and the Greek myth. Re-filed as technology rather
 * than ship so it never reads as something a player can fly.
 */
const RECATEGORISE: Record<string, string> = { titan: "technology" };

/**
 * Ship-launched craft (hull modules), not one of the fifty flyable ships.
 * Kept as "technology" so the ship category stays exactly the reviewer's list.
 */
const NON_CLASS_CRAFT = new Set(["nomad"]);

const removedShips: string[] = [];
const keptTerms = terms.filter((t) => {
  if (t.category !== "ship") return true;
  const key = t.term.toLowerCase();
  if (RECATEGORISE[key]) {
    t.category = RECATEGORISE[key];
    return true;
  }
  if (NON_CLASS_CRAFT.has(key)) {
    t.category = "technology";
    return true;
  }
  if (NAMED_VESSELS.has(key)) return true;
  // Any other ship-category entry is a class: the authoritative list replaces it.
  if (shipNames.has(key)) {
    removedShips.push(`${t.term} (${t.zh}) — superseded by the list`);
    return false;
  }
  removedShips.push(`${t.term} (${t.zh}) — not a listed ship class`);
  return false;
});

const knownStats = new Map(
  known.terms.map((k) => [
    k.term,
    {
      articles: k.articles,
      yearSpread: k.yearSpread,
      firstYear: k.firstYear,
      lastYear: k.lastYear,
    },
  ]),
);
const shipRows = shipTerms(knownStats);
terms.length = 0;
terms.push(...keptTerms, ...shipRows);

const superseded: string[] = [];
for (const t of keptTerms) {
  const note = SHIP_SUPERSEDES[t.term];
  if (note) superseded.push(`${t.term}: ${note}`);
}

terms.sort((a, b) => b.articles - a.articles || a.term.localeCompare(b.term));

const lookup: Record<string, string> = {};
for (const t of terms) {
  lookup[t.term] = t.zh;
  for (const alias of t.aliases) lookup[alias] = t.zh;
}

const output = {
  generated_at: new Date().toISOString(),
  source_review: reviewPath,
  source_review_generated_at: review.generated_at,
  counts: {
    reviewed: review.total_terms,
    accepted: accepted.length,
    rejected: rejected.length,
    pending: pending.length,
    glossary_entries: terms.length,
    with_aliases: Object.values(lookup).length,
  },
  terms,
  lookup,
  rejected_terms: rejected.map((d) => d.term).sort(),
  pending_terms: pending.map((d) => ({ term: d.term, suggested_zh: d.suggested_zh })),
};

await writeFile(OUT_PATH, JSON.stringify(output, null, 2) + "\n", "utf8");

// --- report ------------------------------------------------------------------
const emptyZh = accepted.filter(
  (d) => !(d.final_zh ?? "").trim() && !(d.suggested_zh ?? "").trim(),
);
const aliasGroups = terms.filter((t) => t.aliases.length > 0);

console.log(
  `Accepted ${accepted.length} -> ${terms.length} glossary entries (${aliasGroups.length} merged variants)`,
);
console.log(`Rejected ${rejected.length}, pending ${pending.length}`);
if (emptyZh.length) console.log(`WARNING: ${emptyZh.length} accepted term(s) have no Chinese text`);

if (removedShips.length) {
  console.log(
    `\nReplaced ${removedShips.length} model-derived ship class entries with the authoritative list:`,
  );
  for (const r of removedShips) console.log(`  dropped ${r}`);
}
console.log(`\nShip list: ${shipRows.length} entries (authoritative)`);
if (superseded.length) {
  console.log("Superseded old ship renderings:");
  for (const s of superseded) console.log(`  ${s}`);
}

if (renameLog.length) {
  console.log("\nRules applied:");
  for (const line of renameLog) console.log(`  ${line}`);
}

if (aliasGroups.length) {
  console.log("\nAliases folded:");
  for (const t of aliasGroups)
    console.log(`  ${t.term} -> ${t.zh}  (aliases: ${t.aliases.join(", ")})`);
}

// Same Chinese text used for different English terms in different categories is
// fine; the same text within one category for unrelated terms is suspicious.
const byZh = new Map<string, FinalTerm[]>();
for (const t of terms) {
  if (!byZh.has(t.zh)) byZh.set(t.zh, []);
  byZh.get(t.zh)!.push(t);
}
// Suppress inconsistencies that are recorded as intentional in rules.ts, so the
// report keeps pointing at real problems only.
const separateSet = new Set(KNOWN_SEPARATE.map((k) => k.term));
const knownIssues: string[] = [];
for (const outer of terms) {
  for (const inner of terms) {
    if (inner.term === outer.term || inner.term.length < 4) continue;
    if (!outer.term.includes(inner.term)) continue;
    if (outer.zh.includes(inner.zh) || inner.zh.length < 2) continue;
    if (separateSet.has(inner.term) || separateSet.has(outer.term)) continue;
    knownIssues.push(`"${inner.term}"=${inner.zh} 但 "${outer.term}"=${outer.zh}`);
  }
}
if (knownIssues.length) {
  console.log("\nCompositional inconsistencies NOT explained by rules.ts:");
  for (const line of knownIssues) console.log(`  ${line}`);
}

const collisions = [...byZh.entries()]
  .filter(([, list]) => list.length > 1)
  .map(([zh, list]) => ({ zh, terms: list.map((t) => `${t.term}(${t.category})`) }));
if (collisions.length) {
  console.log("\nSame Chinese text for distinct entries (check they are really the same thing):");
  for (const c of collisions) console.log(`  ${c.zh}: ${c.terms.join(", ")}`);
}

console.log(`\nWrote ${OUT_PATH}`);
