/**
 * Shared types for the translation harness.
 */
import type { FinalTerm } from "../glossary/finalize.ts";

export interface Glossary {
  terms: FinalTerm[];
  /** English (canonical or alias) -> Chinese. */
  lookup: Record<string, string>;
}

export interface Article {
  url: string;
  title: string;
  date: number;
  published: string;
  banner: string | null;
  content: string;
  word_count: number;
}

export interface TranslatedArticle {
  url: string;
  published: string;
  title_en: string;
  title_zh: string;
  content_en_chars: number;
  content_zh: string;
  /** Glossary terms supplied for this article. */
  glossary_used: Record<string, string>;
  /** Protected spans found in the source. */
  protected_spans: string[];
  model: string;
  attempts: number;
  translated_at: string;
  /** Gate results, recorded even when passing. */
  gates: GateResult[];
}

export interface GateResult {
  gate: string;
  passed: boolean;
  detail?: string;
}

export interface TranslateFailure {
  url: string;
  published: string;
  error: string;
  gate?: string;
  at: string;
}
