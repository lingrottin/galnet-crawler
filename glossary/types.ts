/**
 * Shared types for the glossary-building harness.
 *
 * Pipeline:
 *   sample.ts    stratified sample of articles for the model to judge
 *   extract.ts   offline candidate extraction over the whole corpus
 *   discover.ts  model judges which candidates are glossary-worthy, proposes zh
 *   merge.ts     combine, dedupe, emit review sheet
 */
export interface Article {
  url: string;
  title: string;
  date: number;
  published: string;
  banner: string | null;
  content: string;
  word_count: number;
}

/** A capitalised phrase found by offline extraction. */
export interface Candidate {
  term: string;
  /** Occurrences across all 3416 articles (article-level, not token count). */
  articles: number;
  /** Total raw occurrences. */
  mentions: number;
  firstYear: number;
  lastYear: number;
  /** Number of distinct years it appears in — lore terms persist, noise does not. */
  yearSpread: number;
}

/** What the model submits per term via tool call. */
export type TermCategory =
  | "faction"
  | "organisation"
  | "person"
  | "place"
  | "ship"
  | "technology"
  | "species"
  | "title"
  | "jargon"
  | "other";

export interface Proposal {
  term: string;
  /** true if this string is a proper noun in this universe, not ordinary English. */
  is_proper: boolean;
  category: TermCategory;
  suggested_zh: string;
  /** Why it needs a fixed translation; empty if not glossary-worthy. */
  rationale: string;
  /** true when the model is unsure and a human must decide. */
  needs_review: boolean;
  /** A short excerpt showing the term in context. */
  example?: string;
}

export interface MergedTerm extends Proposal {
  articles: number;
  mentions: number;
  firstYear: number;
  lastYear: number;
  yearSpread: number;
  /** offline | model | both */
  sources: string[];
  /** Human decision; filled in during review. */
  status: "proposed" | "accepted" | "rejected";
  final_zh?: string;
  note?: string;
}
