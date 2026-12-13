/**
 * Hard gates: cheap, deterministic checks that catch the failures a model cannot
 * notice about itself.
 *
 * These are deliberately mechanical. Each one answers a question whose wrong
 * answer is invisible in fluent Chinese — a dropped sentence still reads fine, a
 * mangled designation still reads fine, a number that silently changed still
 * reads fine. Only the source knows the difference, so every check is a
 * comparison against the source.
 *
 * A failing gate sends the article to retry with the failure appended to the
 * prompt; after the retry budget it is recorded as failed and never written out.
 */
import { findProtectedSpans, type ProtectedSpan } from "./protect.ts";
import type { Glossary } from "./types.ts";

export interface GateContext {
  source: string;
  sourceTitle: string;
  translation: string;
  translationTitle: string;
  glossary: Glossary;
  /** Terms actually supplied for this article. */
  suppliedTerms: Record<string, string>;
  spans: ProtectedSpan[];
}

export interface GateOutcome {
  gate: string;
  passed: boolean;
  detail?: string;
  /**
   * True when this outcome only reports. A failing advisory gate is a note, not
   * a reason to retry or reject: the model is trusted to make the call, and the
   * cost of a false failure (a correctly translated article discarded after two
   * wasted retries) is higher than the cost of a missed note.
   */
  advisory?: boolean;
}

/** Scale words that legitimately fold into a numeral ("4 million" -> 400 万). */
const SCALE: Record<string, number> = {
  hundred: 100,
  thousand: 1e3,
  million: 1e6,
  billion: 1e9,
  万: 1e4,
  亿: 1e8,
  千: 1e3,
  百: 100,
};

/**
 * Numbers must survive translation.
 *
 * Comparison is by VALUE, not by text, because "4 million credits" legitimately
 * becomes "400 万信用点" — the digits change while the quantity does not. Each
 * source number is also matched against its scaled equivalents so 400 万,
 * 4,000,000 and "4 million" all agree.
 */
function numberCheck(ctx: GateContext): GateOutcome {
  const stripSpans = (text: string): string => {
    let out = text;
    for (const span of ctx.spans) out = out.split(span.text).join(" ");
    return out;
  };

  const collect = (text: string): Set<number> => {
    const values = new Set<number>();
    // Group 1 is the number, group 2 the optional scale word. Getting these
    // backwards once made every article's number set {0}, which quietly turned
    // this gate into a no-op — the kind of bug a gate can never report on itself.
    //
    // The ordinal suffix is consumed rather than left behind: a trailing \b
    // cannot match between "20," and "000th", so "20,000th" used to parse as
    // "20," and the article failed with a phantom missing 20 on every attempt.
    for (const m of text.matchAll(
      /\b(\d[\d,]*(?:\.\d+)?)(?:st|nd|rd|th)?\b(?:\s*(hundred|thousand|million|billion|万|亿|千|百))?/gi,
    )) {
      const num = Number((m[1] ?? "").replace(/,/g, ""));
      if (!Number.isFinite(num)) continue;
      const mult = SCALE[(m[2] ?? "").trim().toLowerCase()] ?? 1;
      // Store the value with its scale word applied, and only that. "4 million"
      // and "400 万" both land on 4e6, so the comparison needs no fuzzy
      // neighbour-matching — and dropping that matching is what makes the gate
      // strict: "6" is no longer satisfied by a stray "60" in the output.
      values.add(num * mult);
    }
    return values;
  };

  const srcValues = collect(stripSpans(ctx.source));
  const dstValues = collect(stripSpans(ctx.translation));
  // Chinese writes small counts as characters: "1 carrier" -> "一艘航母".
  // Only digits are collected above, so those read as dropped numbers unless
  // the characters are converted back. Deliberately limited to 1-10 and the
  // handful of characters with no other common meaning; a wide mapping would
  // make "一百" satisfy a source "1" and hide real omissions.
  const CN_SMALL: Record<string, number> = {
    一: 1,
    二: 2,
    两: 2,
    三: 3,
    四: 4,
    五: 5,
    六: 6,
    七: 7,
    八: 8,
    九: 9,
    十: 10,
  };
  for (const ch of stripSpans(ctx.translation)) {
    const v = CN_SMALL[ch];
    if (v !== undefined) dstValues.add(v);
  }

  const missing: string[] = [];
  for (const value of srcValues) {
    if (!dstValues.has(value)) missing.push(String(value));
  }
  if (missing.length) {
    return {
      gate: "numbers",
      passed: false,
      detail: `missing/changed: ${missing.slice(0, 8).join(", ")}`,
    };
  }
  return { gate: "numbers", passed: true };
}

/** Every protected designation must appear verbatim. */
function designationCheck(ctx: GateContext): GateOutcome {
  const missing: string[] = [];
  for (const span of ctx.spans) {
    if (!ctx.translation.includes(span.text)) missing.push(span.text);
  }
  if (missing.length) {
    return {
      gate: "designations",
      passed: false,
      detail: `${missing.length} missing, e.g. ${missing.slice(0, 5).join(" | ")}`,
    };
  }
  return { gate: "designations", passed: true };
}

/**
 * Paragraph structure must survive: a body with N paragraphs must not collapse
 * into a single block. This is the check that catches "model summarised it".
 */
function structureCheck(ctx: GateContext): GateOutcome {
  const count = (s: string): number => s.split(/\n\s*\n/).filter((p) => p.trim().length > 0).length;
  const src = count(ctx.source);
  const dst = count(ctx.translation);
  if (src <= 1) return { gate: "structure", passed: true };
  // Allow modest merging, refuse wholesale collapse.
  if (dst < Math.ceil(src * 0.6)) {
    return { gate: "structure", passed: false, detail: `${dst} paragraph(s) vs ${src} in source` };
  }
  if (dst > src + Math.ceil(src * 0.5) + 2) {
    return {
      gate: "structure",
      passed: false,
      detail: `${dst} paragraph(s) vs ${src} in source (over-split)`,
    };
  }
  return { gate: "structure", passed: true };
}

/**
 * Glossary adherence — ADVISORY, never blocking.
 *
 * The glossary is a reference, not a rulebook. A supplied term may legitimately
 * not appear in its assigned form when the context shifts: "FSS" is itself
 * recorded as 联邦安全局/全光谱扫描（按上下文而定）, "Vice President" is not
 * 总统, and a word like "Salvation" is a movement in one article and ordinary
 * English in the next. Hard-failing those retried forever on a translation that
 * was already correct, so this only reports.
 */
function glossaryAdvisory(ctx: GateContext): GateOutcome {
  const unused: string[] = [];
  for (const [en, zh] of Object.entries(ctx.suppliedTerms)) {
    if (!zh) continue;
    if (!ctx.source.includes(en)) continue;
    if (ctx.translation.includes(zh)) continue;
    unused.push(`${en} → ${zh}`);
  }
  if (unused.length) {
    return {
      gate: "glossary-advisory",
      passed: false,
      detail: `not used (context may justify): ${unused.slice(0, 5).join(", ")}`,
    };
  }
  return { gate: "glossary-advisory", passed: true };
}

/**
 * Untranslated English left in the body.
 *
 * The model sometimes leaves a whole word or phrase untranslated ("unchecked 蔓延").
 * But Chinese academic style here requires transliteration + parenthetical source
 * — "杜里乌斯（Durius）" — which is correct, not a leftover. So the check removes
 * every legitimate Latin run before looking for violations:
 *   1. parenthetical glosses at any nesting level
 *   2. protected designations (HIP 110620, Pleiades Sector IR-W d1-55)
 *   3. glossary terms supplied for this article
 *   4. hull marks and known Latin tokens (Mk II, SCO, CR)
 * Whatever Latin remains is untranslated prose.
 *
 * ADVISORY. This check depends on a whitelist that can never be complete — an
 * in-universe brand, a quoted English title, or a gloss written with unusual
 * brackets all read as violations. The model is capable enough that a genuine
 * missed translation is rare, while a false positive would discard a correct
 * article after burning the whole retry budget. So it informs; it does not gate.
 */
function leftoverEnglishCheck(ctx: GateContext): GateOutcome {
  let body = ctx.translation;

  // 1. Parenthetical glosses: （...）/ (...) / ［...］, innermost first.
  for (let i = 0; i < 5; i++) {
    const before = body;
    body = body.replace(/[（(\[［][^（()）\[\]［］]*[)）\]］]/g, " ");
    if (body === before) break;
  }

  // 2-4. Legitimate Latin: designations, glossary entries, ships, marks.
  //
  // Removed as whole tokens, not substrings: replacing "Vesperian" inside
  // "Vesperian Nectar" (a source substring of a Chinese rendering) used to leave
  // a dangling "esper-M" that then read as untranslated English.
  const legit: string[] = [];
  for (const span of ctx.spans) legit.push(span.text);
  for (const en of Object.keys(ctx.suppliedTerms)) legit.push(en);
  // Every glossary term whose Chinese rendering is itself Latin: GalNet = GalNet,
  // and unresolved abbreviations like NMLA = NMLA. Those are correct to leave in
  // Latin, so they must never read as untranslated prose.
  for (const t of ctx.glossary.terms) {
    if (t.zh === t.term) {
      legit.push(t.term);
      for (const alias of t.aliases ?? []) legit.push(alias);
    }
  }
  // Also permit any glossary term the model chose to keep in Latin.
  for (const t of ctx.glossary.terms) {
    if (ctx.translation.includes(t.term) && t.term === t.zh) legit.push(t.term);
  }
  legit.push(
    "Mk",
    "I",
    "II",
    "III",
    "IV",
    "V",
    "VI",
    "VII",
    "VIII",
    "IX",
    "X",
    "SCO",
    "FSD",
    "CR",
    "SRV",
    "AX",
    // Catalogue prefixes: they travel with their number, so a bare
    // prefix is legitimate when the rest of the designation is present.
    "HIP",
    "LHS",
    "LTT",
    "HR",
    "HD",
    "BD",
    "CD",
    "CPD",
    "Gliese",
    "GJ",
    "Sector",
    "IC",
    "NGC",
  );
  legit.sort((a, b) => b.length - a.length);
  for (const token of legit) {
    if (token.length < 2 && !/^[IVX]+$/.test(token)) continue;
    const escaped = token.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    body = body.replace(new RegExp(`(?<![A-Za-z])${escaped}(?![A-Za-z])`, "g"), " ");
  }

  // What Latin is left?
  //
  // Note: \b does not work here. Inside Chinese text, "颇 interesting 的" has no
  // word boundary between 颇 and "i" as JS defines it, so the match silently
  // fails and untranslated words slip through. Use explicit lookarounds against
  // Latin letters instead.
  const violations: string[] = [];
  const latinRun =
    /(?<![A-Za-z])[A-Za-z][A-Za-z'’-]{2,}(?:[ ][A-Za-z][A-Za-z'’-]{2,})*(?![A-Za-z])/g;
  for (const m of body.matchAll(latinRun)) {
    violations.push(m[0]);
    if (violations.length >= 5) break;
  }
  if (violations.length) {
    return { gate: "leftover-english", passed: false, detail: violations.join(" | ") };
  }
  return { gate: "leftover-english", passed: true };
}

/** The output must actually be Chinese, not an echo or an English paraphrase. */
/**
 * The model must actually translate, not echo the source back.
 *
 * This is a categorical check — did any prose get translated — and nothing more.
 *
 * It has now failed twice as a proportional check, so the numbers are recorded
 * here rather than rediscovered. At a 35% threshold it rejected legitimate
 * articles whose bodies are mostly faction names; at a 10% threshold it still
 * rejected the Starport Status Updates, whose correct Chinese rendering is a
 * sentence of prose followed by two hundred Latin starport names. GalNet
 * genuinely does contain articles that are almost entirely designations, so no
 * cutoff on the Chinese share can separate "translated the frame, kept the names"
 * from "did not translate at all".
 *
 * What remains is the one signal that is unambiguous: a body that is long enough
 * to contain prose yet has no Chinese at all was not translated. Whether a name
 * list was transliterated is a judgement for the reader, so leftoverEnglishCheck
 * still reports it.
 */
function scriptCheck(ctx: GateContext): GateOutcome {
  const cjk = (ctx.translation.match(/[\u3400-\u9fff]/g) ?? []).length;
  // An article with no body (a store announcement, a headline-only notice) can
  // only be translated to an empty body. Demanding Chinese here asks the model
  // to invent text, and it correctly refuses every time — "Adder Ship Kit!"
  // burned six retries producing nothing before this check existed.
  if (ctx.source.trim().length === 0) {
    return { gate: "script", passed: ctx.translation.trim().length === 0 };
  }
  if (ctx.translation.replace(/\s/g, "").length === 0) {
    return { gate: "script", passed: false, detail: "empty output" };
  }
  if (ctx.source.length >= 200 && cjk === 0) {
    return {
      gate: "script",
      passed: false,
      detail: "no Chinese characters at all (source echoed)",
    };
  }
  return { gate: "script", passed: true };
}

/**
 * The model must not wrap the translation in scaffolding.
 *
 * Deliberately narrow. "Here are this week's major stories." is a real GalNet
 * opening line, and its correct Chinese rendering begins 以下是 — so matching
 * opening phrases as preambles rejected a whole class of legitimate articles
 * (42 rejects, every one of them a faithful translation of a source sentence).
 * Whether a sentence came from the source or from the model cannot be decided
 * by looking at the output; only structure the source never has is safe to
 * reject here.
 */
function strayTextCheck(ctx: GateContext): GateOutcome {
  const bad: string[] = [];
  if (/^```/.test(ctx.translation.trim())) bad.push("markdown fence");
  // A wrapper that names the deliverable in third person is never source prose.
  if (/^(?:译文|Translation|Chinese translation)\s*[:：]/.test(ctx.translation.trim()))
    bad.push("preamble");
  if (/(?:^|\n)\s*(?:译注|译者注|Note:|Translator)/.test(ctx.translation))
    bad.push("translator note");
  if (bad.length) return { gate: "stray", passed: false, detail: bad.join(", ") };
  return { gate: "stray", passed: true };
}

/**
 * Rule 8: a space between Chinese characters and Latin text.
 *
 * Digits are exempt. The rule exists because "Thargoid 舰队" needs air around
 * the Latin run, and Chinese typesetting convention does not apply that to
 * numerals: 3304年3月1日, 第3轮, 2艘 are all correct without a space, and demanding
 * one rejects ordinary dates. Only the letter/character boundary is enforced.
 */
function spacingCheck(ctx: GateContext): GateOutcome {
  const violations: string[] = [];
  for (const m of ctx.translation.matchAll(/[\u3400-\u9fff][A-Za-z]|[A-Za-z][\u3400-\u9fff]/g)) {
    const idx = m.index ?? 0;
    const near = ctx.translation.slice(Math.max(0, idx - 40), idx + 40);
    if (ctx.spans.some((s) => near.includes(s.text))) continue;
    violations.push(m[0]);
    if (violations.length >= 6) break;
  }
  if (violations.length) {
    return { gate: "spacing", passed: false, detail: violations.join(" ") };
  }
  return { gate: "spacing", passed: true };
}

/** Empty or whitespace-only titles are a failure, not a pass. */
function titleCheck(ctx: GateContext): GateOutcome {
  if (!ctx.sourceTitle.trim()) return { gate: "title", passed: true };
  if (!ctx.translationTitle.trim()) return { gate: "title", passed: false, detail: "empty title" };
  const cjk = (ctx.translationTitle.match(/[\u3400-\u9fff]/g) ?? []).length;
  if (cjk === 0) return { gate: "title", passed: false, detail: "title has no Chinese" };
  return { gate: "title", passed: true };
}

/**
 * The three blocking gates.
 *
 * Reduced from eight. The dropped ones (`structure`, `title`, `stray`) judge
 * *form*; on an individual article a false positive silently discards a correct
 * translation, and there is no reviewer in the loop to notice. What remains are
 * the checks whose wrong answer is invisible in fluent Chinese and whose right
 * answer is knowable from the source alone: did prose get translated, did a
 * number change, did a designation get mangled.
 *
 * `structure`, `title` and `stray` are still defined above and still run as
 * advisories below — the code is kept because it reports, and a report costs
 * nothing when nothing is rejected on it.
 */
export const GATES = [scriptCheck, numberCheck, designationCheck];

/**
 * Gates that only report. They are run and recorded, but a failure here never
 * triggers a retry or a rejection.
 */
export const ADVISORY_GATES = [
  glossaryAdvisory,
  leftoverEnglishCheck,
  structureCheck,
  titleCheck,
  strayTextCheck,
];

export interface GateReport {
  blocking: GateOutcome[];
  advisory: GateOutcome[];
  /** True only when every blocking gate passed. */
  passed: boolean;
}

/** Runs blocking gates plus advisory ones separately. */
export function runGates(ctx: GateContext): GateReport {
  const run = (gate: (c: GateContext) => GateOutcome): GateOutcome => {
    try {
      return gate(ctx);
    } catch (err) {
      return { gate: gate.name, passed: false, detail: `gate threw: ${(err as Error).message}` };
    }
  };
  const blocking = GATES.map(run);
  const advisory = ADVISORY_GATES.map((gate) => ({ ...run(gate), advisory: true }));
  return { blocking, advisory, passed: blocking.every((o) => o.passed) };
}

/** All outcomes, blocking first, for storage. */
export function allOutcomes(report: GateReport): GateOutcome[] {
  return [...report.blocking, ...report.advisory];
}

/** Human-readable retry hint built from the failed blocking gates only. */
export function failureHint(outcomes: GateOutcome[]): string {
  const failed = outcomes.filter((o) => !o.passed && !o.advisory);
  if (!failed.length) return "";
  const lines = failed.map((f) => `- ${f.gate}: ${f.detail ?? "failed"}`);
  return [
    "Your previous translation failed these checks. Fix them and translate the whole article again.",
    ...lines,
  ].join("\n");
}

export { findProtectedSpans };
