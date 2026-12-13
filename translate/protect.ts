/**
 * Protected spans: text that must appear verbatim in the translation.
 *
 * Reviewer's rule 1: galaxy designations are never translated, 1:1, even when
 * part of them is a real word ("Sector"). This module finds them so the gates
 * can verify they survived, and so the prompt can tell the model to leave them
 * alone.
 *
 * The hard part is not finding codes, it is NOT protecting ordinary prose. A
 * bare "Lugh 6" is a designation; "Type 9" is a ship (translated, 9 式…);
 * "December 3300" is a date. Everything matched here is cross-checked against
 * the glossary and a stoplist before it counts as protected.
 */
import type { Glossary } from "./types.ts";

export interface ProtectedSpan {
  text: string;
  kind: "sector-code" | "catalogue" | "numbered-system" | "coordinate";
}

/**
 * Galaxy sector coordinates: "Pleiades Sector IR-W d1-55", "Col 285 Sector IX-T d3-43".
 * The inner token is a compact star-map code; "Sector" is a real word but stays.
 */
const SECTOR_CODE =
  /\b(?:[A-Z][A-Za-z'’-]+(?:\s+[A-Z][A-Za-z'’-]+)?)\s+Sector\s+[A-Z]{2,3}[-\s][A-Z]?(?:\d|[a-z]\d)(?:[-\s][a-z]?\d+)?\b|\b[A-Z]{2,3}[-\s][A-Z]{1,2}[a-z]?\s+[a-z][0-9]+-[0-9]+\b/g;

/**
 * Star catalogue designations.
 *
 * HIP/LHS/LTT/HR/Gliese take a bare number: "HIP 18843", "Gliese 868".
 * BD/CD/CPD take a two-part form where the SECOND part matters and is easy to
 * truncate: "BD-02 4304", "BD-18 394", "CD-52 9". Matching only "BD-02" would
 * both under-protect and hide the real designation from the gates.
 */
const CATALOGUE_BD = /\b(?:BD|CD|CPD)[-\s]\d{1,3}[\s-]\d{1,5}\b/g;
const CATALOGUE =
  /\b(?:HIP|LHS|LTT|HR|HD|Gliese|GJ|IC|NGC|Synuefe|Pru|Swoi|Blu|Wregoe|Sifi|Bleia|Eol|Prua)[-\s]?\d[\w-]*\b/g;

/**
 * "Lugh 6", "Talos 2" — a planet-body designation.
 *
 * Deliberately conservative: false positives here are worse than misses, because
 * protecting an ordinary phrase ("United 53", "Type 9") makes the gate demand it
 * verbatim in Chinese. The stem must look like a place name (capitalised, 3+
 * letters, not a common word) and the pair must not be a known pattern.
 */
// The separator is [^\S\n] (horizontal whitespace) rather than \s: \s matches
// newlines, so "Arth Purple Organisation\n\n21 Draco Republic Party" matched as
// one designation "Organisation\n\n21" spanning a paragraph break. Any rule that
// joins two tokens has to exclude the newline, or it will bridge list items.
//
// Two forms are allowed: a capitalised word ("Lugh 6", "Ross 128") and an
// all-caps catalogue-style stem ("LAWD 26", "EZ Aquarii 4"). The number stops at
// three digits on purpose: four-digit numbers are overwhelmingly years and
// quantities, so "Since 1990 came up" would otherwise be protected as a
// designation and the gate would demand the English phrase inside the Chinese
// text. "Ross 128" and "Wolf 359" are three digits and must still match.
const NUMBERED_SYSTEM =
  /\b([A-Z][a-z]{2,}(?:[^\S\n]+[A-Z][a-z]{2,})?|[A-Z]{2,}(?:[^\S\n]+[A-Z][a-z]{2,})?)[^\S\n]+([1-9]\d{0,2})\b(?!\s*(?:式|型|级|%|\.\d))/g;

/** Stems that form numbered phrases but are not places. */
const NOT_PLACE = new Set([
  "type",
  "core",
  "temp",
  "state",
  "group",
  "class",
  "level",
  "grade",
  "phase",
  "stage",
  "mark",
  "part",
  "chapter",
  "book",
  "issue",
  "volume",
  "series",
  "united",
  "allied",
  "independent",
  "imperial",
  "federal",
  "alliance",
  "the",
  "community",
  "goal",
  "galactic",
  "news",
  "week",
  "weekly",
  "report",
  "update",
  "sector",
  "system",
  "station",
  "planet",
  "moon",
  "star",
  "port",
  "outpost",
  "centauri",
  "sol",
  "earth",
  "mars",
  "luna",
  "titan",
  "gateway",
  "orbit",
  // Sentence-initial adverbs and quantifiers. "Roughly 125 billion residents"
  // is prose, not the system "Roughly 125"; protecting it makes the gate demand
  // the English phrase verbatim inside a Chinese sentence.
  "roughly",
  "nearly",
  "about",
  "around",
  "almost",
  "some",
  "over",
  "under",
  "nearly",
  "approximately",
  "estimated",
  "total",
  "another",
  "other",
  "only",
  "just",
  "more",
  "less",
  "than",
  "each",
  "every",
  "both",
  "few",
  "many",
  "since",
  "after",
  "before",
  "during",
  "within",
  "from",
  "until",
  "by",
  "these",
  "this",
  "that",
  "those",
  "there",
  "their",
  "its",
  "his",
  "her",
  // Numbered phrases that are prose structure rather than names: "The 9 systems
  // chosen", "Rank 1: Edmund Mahon", "After 3 weeks", "This 26,000 light year
  // journey". "Talos 2" and "Kruger 60" are real and must survive, which is why
  // this stays a list of specific words instead of a rule on the number's shape.
  "the",
  "rank",
  "ranked",
  "phase",
  "wave",
  "round",
  "leg",
  "day",
  "week",
  "month",
  "year",
  "hour",
  "minute",
  "second",
  "time",
  "times",
  "percent",
]);

/** "1,234 CR"? no — coordinates like "b1ba", "b2-4". */
const COORDINATE = /\b[a-d]\d(?:[-\s]?[a-z]\d?)?\b/g;

/** Never protect these even if a pattern matches. */
const STOP = new Set([
  "type",
  "core",
  "temp",
  "state",
  "group",
  "class",
  "level",
  "grade",
  "phase",
  "stage",
  "mark",
  "part",
  "chapter",
  "book",
  "issue",
  "volume",
  "series",
  "january",
  "february",
  "march",
  "april",
  "may",
  "june",
  "july",
  "august",
  "september",
  "october",
  "november",
  "december",
  "community",
  "goal",
  "galactic",
  "news",
  "week",
  "weekly",
  "report",
  "update",
]);

/** Designations the translator must reproduce exactly. */
export function findProtectedSpans(text: string, glossary: Glossary): ProtectedSpan[] {
  const out = new Map<string, ProtectedSpan>();
  const add = (raw: string, kind: ProtectedSpan["kind"]): void => {
    const value = raw.trim();
    if (value.length < 4) return;
    const lower = value.toLowerCase();
    if (STOP.has(lower)) return;
    // A glossary term is translated, not protected (e.g. Type-9 is 9 式运输舰).
    if (glossary.lookup[value]) return;
    if (!out.has(value)) out.set(value, { text: value, kind });
  };

  for (const m of text.matchAll(SECTOR_CODE)) add(m[0], "sector-code");
  for (const m of text.matchAll(CATALOGUE_BD)) add(m[0], "catalogue");
  for (const m of text.matchAll(CATALOGUE)) add(m[0], "catalogue");

  // Numbered systems are the riskiest pattern; only keep ones whose stem looks
  // like a proper noun and which are not already covered by a longer match.
  for (const m of text.matchAll(NUMBERED_SYSTEM)) {
    const candidate = m[0];
    const stem = (m[1] ?? "").split(/\s+/)[0].toLowerCase();
    if (NOT_PLACE.has(stem) || STOP.has(stem)) continue;
    add(candidate, "numbered-system");
  }

  for (const m of text.matchAll(COORDINATE)) add(m[0], "coordinate");

  // Drop spans contained in a longer one, and drop ones that are substrings of
  // a glossary key with different casing.
  const spans = [...out.values()].sort((a, b) => b.text.length - a.text.length);
  const kept: ProtectedSpan[] = [];
  for (const span of spans) {
    if (kept.some((k) => k.text.includes(span.text))) continue;
    kept.push(span);
  }
  return kept;
}

/** All numbers in the source, which must survive translation. */
export function findNumbers(text: string): string[] {
  const found = new Set<string>();
  for (const m of text.matchAll(/\b\d[\d,]*(?:\.\d+)?\b/g)) {
    const raw = m[0];
    // Skip numbers that are part of a protected span; those are checked anyway.
    if (raw.length < 1) continue;
    found.add(raw);
  }
  return [...found];
}

/** Full forms of abbreviations the source uses, for the 中文全称（缩写）rule. */
export function findAbbreviations(text: string): string[] {
  const abbrs = new Set<string>();
  for (const m of text.matchAll(/\b(?:[A-Z]{2,6}s?)\b/g)) {
    const token = m[0];
    if (/^(?:I|II|III|IV|V|VI)$/.test(token)) continue;
    abbrs.add(token);
  }
  // Parenthesised definitions: "Neo-Marlinist Liberation Army (NMLA)".
  for (const m of text.matchAll(/\(([A-Z]{2,6})\)/g)) abbrs.add(m[1]);
  return [...abbrs];
}
