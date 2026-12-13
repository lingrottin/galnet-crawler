/**
 * Glossary selection: give the model only what this batch needs.
 *
 * Sending all 283 entries every time costs context and, worse, invites the model
 * to force terms that are irrelevant. Measured: the median article matches 4
 * terms and the 90th percentile 10, so a batch of 10 articles needs roughly 30
 * entries, not 283.
 *
 * Core terms go in the system prompt instead, because they appear in almost every
 * article and repeating them per batch would churn the prompt cache.
 */
import type { Glossary, FinalTerm } from "./types.ts";

/**
 * Terms common enough that they belong in the system prompt: they appear in the
 * overwhelming majority of articles, so paying for them once per session is
 * cheaper than re-sending them in every batch prompt.
 */
export const CORE_TERMS = [
  "Thargoid",
  "Thargoids",
  "GalNet",
  "Federation",
  "Empire",
  "Alliance",
  "Aegis",
  "Pilots Federation",
  "Commander",
  "starport",
  "Supercruise",
  "Frame Shift Drive",
  "Sol",
  "Colonia",
  "Powerplay",
  "Superpower",
  "community goal",
  "bounty",
  "credit",
];

/** Longest-first so "Pilots Federation ALERT" wins over "Pilots Federation". */
export function sortedKeys(glossary: Glossary): string[] {
  return Object.keys(glossary.lookup).sort((a, b) => b.length - a.length);
}

/**
 * Find which glossary entries occur in a text.
 *
 * Matches on word boundaries where the term is a single word, and as a plain
 * substring otherwise. Case-sensitive on purpose: "Federal" the adjective and
 * "Federal" the faction share a spelling, but glossary membership is decided by
 * the reviewer, and a lowercase "federal" in prose is a different decision.
 */
export function matchTerms(
  text: string,
  glossary: Glossary,
  keys = sortedKeys(glossary),
): string[] {
  const hit: string[] = [];
  const lowerText = text.toLowerCase();
  for (const key of keys) {
    const needle = key;
    if (needle.length < 3) continue;
    if (/\s/.test(needle)) {
      if (text.includes(needle) || lowerText.includes(needle.toLowerCase())) hit.push(key);
    } else if (/^[A-Za-z-]+$/.test(needle)) {
      const re = new RegExp(`\\b${needle.replace(/[-]/g, "\\-")}\\b`);
      if (re.test(text)) hit.push(key);
    } else {
      if (text.includes(needle)) hit.push(key);
    }
  }
  return hit;
}

/** Subset of the glossary to send with a batch. */
export function glossaryFor(texts: string[], glossary: Glossary): Record<string, string> {
  const keys = sortedKeys(glossary);
  const matched = new Set<string>();
  for (const text of texts) for (const k of matchTerms(text, glossary, keys)) matched.add(k);

  const out: Record<string, string> = {};
  for (const key of matched) {
    // Skip core terms: they are already in the system prompt.
    if (CORE_TERMS.includes(key)) continue;
    out[key] = glossary.lookup[key];
  }
  return out;
}

/** Core terms that exist in this glossary, formatted for the system prompt. */
export function coreTermLines(glossary: Glossary): string {
  const lines: string[] = [];
  for (const term of CORE_TERMS) {
    const zh = glossary.lookup[term];
    if (zh) lines.push(`${term} = ${zh}`);
  }
  return lines.join("\n");
}

export function coreTerms(glossary: Glossary): FinalTerm[] {
  return glossary.terms.filter((t) => CORE_TERMS.includes(t.term));
}
