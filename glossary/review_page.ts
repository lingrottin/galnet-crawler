/**
 * Build a self-contained review page from terms.json.
 *
 * The output is a single HTML file with the data embedded and no external
 * requests, so it works from a phone, an email attachment, or a file:// path
 * with no server. Edits are kept in localStorage and exported as JSON.
 *
 *   node glossary/review_page.ts
 *   node glossary/review_page.ts --limit 120   # trim for a smaller file
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR } from "../lib.ts";
import type { MergedTerm } from "./types.ts";

const GLOSSARY_DIR = path.join(RESULTS_DIR, "glossary");
const TERMS_PATH = path.join(GLOSSARY_DIR, "terms.json");
const TEMPLATE_PATH = path.join("glossary", "review_template.html");
const OUT_PATH = path.join(GLOSSARY_DIR, "review.html");

/** Trim payload entries the page does not display. */
interface PageTerm {
  term: string;
  category: string;
  articles: number;
  yearSpread: number;
  firstYear: number;
  lastYear: number;
  suggested_zh: string;
  rationale: string;
  example?: string;
  needs_review: boolean;
  /** Hand-written core term: trusted, so the page starts it as accepted. */
  seed: boolean;
}

const argOf = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : fallback;
};

const limit = argOf("--limit", 0);

const raw = JSON.parse(await readFile(TERMS_PATH, "utf8")) as { terms: MergedTerm[] };
let terms = raw.terms;

if (limit > 0) terms = terms.slice(0, limit);

const pageTerms: PageTerm[] = terms.map((t) => ({
  term: t.term,
  category: t.category,
  articles: t.articles,
  yearSpread: t.yearSpread,
  firstYear: t.firstYear,
  lastYear: t.lastYear,
  suggested_zh: t.final_zh || t.suggested_zh || "",
  rationale: t.rationale || "",
  ...(t.example ? { example: t.example } : {}),
  needs_review: t.needs_review,
  seed: t.sources.includes("seed"),
}));

const payload = {
  generated_at: new Date().toISOString().slice(0, 10),
  total: pageTerms.length,
  terms: pageTerms,
};

const template = await readFile(TEMPLATE_PATH, "utf8");
if (!template.includes("/*__DATA__*/")) {
  throw new Error(`${TEMPLATE_PATH} is missing the /*__DATA__*/ placeholder`);
}

// JSON is embedded inside a <script> block; escaping the closing tag sequence
// prevents a term containing "</script>" from breaking out of it.
const json = JSON.stringify(payload).replace(/</g, "\\u003c");
const html = template.replace("/*__DATA__*/", json);

await mkdir(path.dirname(OUT_PATH), { recursive: true });
await writeFile(OUT_PATH, html, "utf8");

const kb = (Buffer.byteLength(html) / 1024).toFixed(0);
console.log(`Wrote ${OUT_PATH} (${kb} KB, ${pageTerms.length} terms)`);
console.log(`Open it directly — no server needed. Edits stay in the browser until exported.`);
