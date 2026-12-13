#!/usr/bin/env node
/**
 * Full-archive translation harness.
 *
 * Design points, each chosen against a measured property of the corpus:
 *
 * - **Lazy glossary.** All 283 entries are never sent. The median article
 *   matches 4 terms, so a batch of 10 needs ~30. Sending everything wastes
 *   context and pushes the model to force irrelevant terms in.
 * - **Core terms in the system prompt.** The ~19 terms in nearly every article
 *   sit above the cache breakpoint, so they are paid for once per session.
 * - **Batched, cache-friendly.** Articles are grouped up to a token budget; the
 *   prompt prefix (system + rules + core glossary) is byte-identical across
 *   batches so the provider can cache it.
 * - **Hard gates.** Every translation is checked against the source before it is
 *   accepted; a failing article is retried with the failure appended, then
 *   recorded and skipped rather than written.
 * - **Resumable.** Each article is written to a per-month file as it passes, so
 *   a quota exhaustion or Ctrl-C loses at most one batch.
 *
 *   node translate/run.ts [--limit 50] [--batch 8] [--dry-run]
 *   node translate/run.ts --year 3301 --month 02
 *
 * Env: QWEN_API_KEY / QWEN_BASE_URL (or --env-file=glossary/.env)
 *
 * Never enable streaming. Qwen returns the real id in the first streaming
 * tool-call chunk and an empty id in every chunk after it; any client that
 * merges chunks overwrites the id and the call is lost. This harness reads the
 * whole non-streamed response, so it is unaffected — keep it that way.
 */
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR } from "../lib.ts";
import { runGates, allOutcomes, failureHint, type GateOutcome } from "./gates.ts";
import { findProtectedSpans } from "./protect.ts";
import { coreTermLines, glossaryFor } from "./select.ts";
import type {
  Article,
  GateResult,
  Glossary,
  TranslateFailure,
  TranslatedArticle,
} from "./types.ts";

const GLOSSARY_PATH = path.join(RESULTS_DIR, "glossary", "terms-final.json");
const OUT_DIR = path.join(RESULTS_DIR, "translated");
const FAILURES_PATH = path.join(RESULTS_DIR, "translate_failures.json");
/** Rejected drafts, kept so a gate can be audited after the fact. */
const REJECTS_PATH = path.join(RESULTS_DIR, "translate_rejects.json");

const BASE_URL = (
  process.env.QWEN_BASE_URL ?? "https://dashscope.aliyuncs.com/compatible-mode/v1"
).replace(/\/+$/, "");
const API_KEY = process.env.QWEN_API_KEY ?? process.env.OPENAI_API_KEY ?? "";
const MODEL = process.env.TRANSLATE_MODEL ?? "qwen3.8-flash";

/* ------------------------------------------------------------------ rules -- */

/**
 * The reviewer's preferences, written as instructions rather than a list of
 * examples: a model follows a stated rule far more reliably than it infers one.
 */
const RULES = `You are translating the in-universe news service GalNet from Elite Dangerous (34th century) into Simplified Chinese for readers who play the game in English.

Translate faithfully and completely. Do not summarise, do not omit sentences, do not add commentary.

NAMING AND NUMERALS
1. Galaxy designations are NEVER translated, character for character, even when part of one is an ordinary word such as "Sector". Write "Pleiades Sector IR-W d1-55", "Col 285 Sector IX-T b3-3", "HIP 18843", "BD-02 4304" exactly as the source does.
2. Prefer semantic translation for proper nouns. Transliterate only when nothing sensible can be derived from the meaning.
3. Things that resist semantic translation — especially personal names and place names — are transliterated with the source in parentheses: 卡尔瓦坎（Calhuacan）. This applies even when the term is in the glossary, EXCEPT for names that are already Chinese-looking (Li Yong-Rui = 李永瑞).
4. Do not gloss names that read like handles or player names. Commanders are players; leave their names untranslated.
5. Glossary transliterations are NOT glossed with the source unless they are a person or a place. If the glossary says Aegis = 宙斯盾, write 宙斯盾, not 宙斯盾（Aegis）.
6. Source abbreviations become 中文全称（缩写）, e.g. 联邦情报局（FIA）. Do not invent an abbreviation the source does not use. If an abbreviation cannot be resolved from context and is not in the glossary, leave it as-is.
7. A product mark becomes the numeral first: "Krait Mk II" = II 型毒蛇级, not 毒蛇级 II.
8. Put a space between Chinese characters and Latin letters or digits: "II 型毒蛇级", "3308 年".

STYLE
- Ledger-style seriousness: this is a news wire, not marketing copy. Do not use exclamation marks the source lacks.
- Keep paragraph breaks exactly as the source has them.
- Numbers, dates, quantities and percentages must match the source.

OUTPUT
Return only the JSON object described in the user message. No markdown fences, no preamble.

Nothing may be left in English. If a word is not a designation, not an abbreviation the source leaves unresolved, and not a player handle, translate it. Blooming words such as "unchecked", "blight" or "outbreak" in a headline are ordinary English and must be translated.`;

interface ChatMessage {
  role: "system" | "user" | "assistant";
  content: string;
}

/* ------------------------------------------------------------------- http -- */

class FatalError extends Error {}

async function callModel(messages: ChatMessage[], attempt = 0): Promise<string> {
  const maxAttempts = 4;
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model: MODEL,
        messages,
        temperature: 0.3,
        /**
         * Qwen3.8 enables thinking by default, and on a translation task it is
         * almost all waste: measured on a one-sentence input, the reply was 128
         * output tokens of which 117 were reasoning. Across a real batch that
         * came to ~4,400 output tokens per article for a few hundred characters
         * of Chinese — roughly seven times the cost and the entire reason a
         * nine-article run took six minutes.
         *
         * `enable_thinking` is not an OpenAI parameter, so it rides in the body
         * rather than a typed field. With it off the same input returned 8
         * tokens and identical text.
         */
        enable_thinking: false,
        stream: false,
        max_tokens: 16_000,
        response_format: { type: "json_object" },
      }),
      signal: AbortSignal.timeout(240_000),
    });

    if (!res.ok) {
      const body = await res.text();
      if (res.status === 401 || res.status === 402 || res.status === 403) {
        throw new FatalError(`HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
      if ((res.status === 429 || res.status >= 500) && attempt + 1 < maxAttempts) {
        const wait = Math.min(30_000, 1000 * 2 ** attempt);
        console.warn(`  HTTP ${res.status}, retrying in ${wait}ms`);
        await new Promise((r) => setTimeout(r, wait));
        return callModel(messages, attempt + 1);
      }
      throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as {
      choices?: { message?: { content?: string }; finish_reason?: string }[];
      usage?: {
        prompt_tokens?: number;
        completion_tokens?: number;
        prompt_tokens_details?: { cached_tokens?: number };
      };
    };
    const choice = data.choices?.[0];
    if (choice?.finish_reason === "length") {
      throw new Error("output truncated (finish_reason=length)");
    }
    const content = choice?.message?.content;
    if (!content) throw new Error("empty response");
    lastUsage = data.usage ?? null;
    return content;
  } catch (err) {
    if (err instanceof FatalError) throw err;
    if (attempt + 1 < maxAttempts) {
      const wait = Math.min(30_000, 1000 * 2 ** attempt);
      console.warn(`  ${(err as Error).message}; retrying in ${wait}ms`);
      await new Promise((r) => setTimeout(r, wait));
      return callModel(messages, attempt + 1);
    }
    throw err;
  }
}

let lastUsage: {
  prompt_tokens?: number;
  completion_tokens?: number;
  prompt_tokens_details?: { cached_tokens?: number };
} | null = null;

/* ------------------------------------------------------------------ json --- */

interface BatchReplyEntry {
  id: string;
  title: string;
  content: string;
}

/** Extract the JSON payload tolerating fences and stray prose around it. */
function parseReply(raw: string): BatchReplyEntry[] {
  let text = raw.trim();
  text = text.replace(/^```(?:json)?\s*/, "").replace(/```\s*$/, "");
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  if (start >= 0 && end > start) text = text.slice(start, end + 1);

  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new Error("response is not valid JSON");
  }
  const entries = (parsed as { articles?: unknown }).articles;
  if (!Array.isArray(entries)) throw new Error('response has no "articles" array');
  return entries.map((e) => {
    const o = e as Record<string, unknown>;
    return {
      id: String(o.id ?? ""),
      title: typeof o.title === "string" ? o.title : "",
      content: typeof o.content === "string" ? o.content : "",
    };
  });
}

/* ---------------------------------------------------------------- prompts -- */

function systemPrompt(glossary: Glossary): string {
  const core = coreTermLines(glossary);
  return `${RULES}

CORE GLOSSARY (always use these renderings; they occur in almost every article)
${core}`;
}

interface BatchItem {
  article: Article;
  spans: ReturnType<typeof findProtectedSpans>;
}

function userPrompt(items: BatchItem[], terms: Record<string, string>): string {
  const termBlock = Object.keys(terms).length
    ? `\nGLOSSARY FOR THIS BATCH (authoritative; use these exact renderings)\n${Object.entries(
        terms,
      )
        .map(([en, zh]) => `${en} = ${zh}`)
        .join("\n")}\n`
    : "";

  const blocks = items
    .map((item) => {
      const id = item.article.url;
      const designations = item.spans.length
        ? `\n<keep_verbatim>${item.spans.map((s) => s.text).join(" | ")}</keep_verbatim>`
        : "";
      return [
        `<article id="${id}">`,
        `<title>${item.article.title}</title>`,
        designations.trim(),
        item.article.content,
        `</article>`,
      ]
        .filter(Boolean)
        .join("\n");
    })
    .join("\n\n");

  return `${termBlock}
Translate each article below into Simplified Chinese.

Return one JSON object, no prose:
{"articles":[{"id":"<id from the article tag>","title":"<translated title>","content":"<translated body>"}]}

Rules for this response:
- Keep every "id" exactly as given.
- Keep the "\\n\\n" paragraph breaks inside content.
- <keep_verbatim> lists designations that must appear character for character in the
  Chinese text. It is metadata: never copy the tag, or the words around it, into
  your output.
- Translate the <title> line. The title is part of the article.

${blocks}`;
}

/* ------------------------------------------------------------------- main -- */

const argOf = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : fallback;
};

const limit = argOf("--limit", Infinity);
const batchSize = argOf("--batch", 8);
const onlyYear = process.argv.includes("--year") ? argOf("--year", 0) : null;
const onlyMonth = process.argv.includes("--month") ? argOf("--month", 0) : null;
const maxAttempts = argOf("--attempts", 3);
const dryRun = process.argv.includes("--dry-run");

if (!API_KEY && !dryRun) {
  console.error("No API key. Set QWEN_API_KEY (or OPENAI_API_KEY), or use --dry-run.");
  process.exit(1);
}

/* --- load articles --- */
const articles: Article[] = [];
const years = (await readdir(path.join(RESULTS_DIR, "markdown")))
  .filter((d) => /^\d{4}$/.test(d))
  .sort();
for (const year of years) {
  const dir = path.join(RESULTS_DIR, "markdown", year);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".json")).sort()) {
    articles.push(...(JSON.parse(await readFile(path.join(dir, file), "utf8")) as Article[]));
  }
}
articles.sort((a, b) => a.date - b.date || a.title.localeCompare(b.title));

const glossary = JSON.parse(await readFile(GLOSSARY_PATH, "utf8")) as Glossary;

/* --- what is already done --- */
const done = new Set<string>();
const monthFile = (a: { published: string }): string => {
  const [y, m] = a.published.split("-");
  return path.join(OUT_DIR, y, `${m}.json`);
};
for (const year of years) {
  const dir = path.join(OUT_DIR, year);
  try {
    for (const file of (await readdir(dir)).filter((f) => f.endsWith(".json"))) {
      for (const record of JSON.parse(
        await readFile(path.join(dir, file), "utf8"),
      ) as TranslatedArticle[]) {
        done.add(record.url);
      }
    }
  } catch {
    // no output yet for this year
  }
}

let queue = articles.filter((a) => !done.has(a.url));
if (onlyYear !== null) queue = queue.filter((a) => Number(a.published.slice(0, 4)) === onlyYear);
if (onlyMonth !== null) queue = queue.filter((a) => Number(a.published.slice(5, 7)) === onlyMonth);
queue = queue.slice(0, limit === Infinity ? undefined : limit);

console.log(`Articles total:   ${articles.length}`);
console.log(`Already translated: ${done.size}`);
console.log(`Queue:            ${queue.length}`);
if (queue.length === 0) {
  console.log("Nothing to do.");
  process.exit(0);
}

/* --- batching by rough token budget --- */
const CHARS_PER_TOKEN = 3.4; // English prose, conservative
const BATCH_TOKEN_BUDGET = 9_000;
const batches: Article[][] = [];
let current: Article[] = [];
let currentChars = 0;
for (const article of queue) {
  const size = article.title.length + article.content.length;
  if (current.length >= batchSize || (currentChars + size) / CHARS_PER_TOKEN > BATCH_TOKEN_BUDGET) {
    if (current.length) batches.push(current);
    current = [];
    currentChars = 0;
  }
  current.push(article);
  currentChars += size;
}
if (current.length) batches.push(current);

console.log(
  `Batches:          ${batches.length} (≤${batchSize} articles, ~${BATCH_TOKEN_BUDGET} input tokens each)`,
);
if (dryRun) {
  for (const [i, batch] of batches.slice(0, 3).entries()) {
    const terms = glossaryFor(
      batch.map((a) => a.title + "\n" + a.content),
      glossary,
    );
    console.log(
      `\nbatch ${i + 1}: ${batch.length} articles, ${Object.keys(terms).length} glossary terms`,
    );
    console.log(`  articles: ${batch.map((a) => a.published).join(", ")}`);
    console.log(
      `  terms: ${Object.keys(terms).slice(0, 12).join(", ")}${Object.keys(terms).length > 12 ? " …" : ""}`,
    );
  }
  process.exit(0);
}

/* --- run --- */
const failures: TranslateFailure[] = [];
const started = Date.now();
let translated = 0;
let totalPrompt = 0;
let totalCompletion = 0;
let totalCached = 0;

async function saveRecords(records: TranslatedArticle[]): Promise<void> {
  const byFile = new Map<string, TranslatedArticle[]>();
  for (const r of records) {
    const file = monthFile(r);
    if (!byFile.has(file)) byFile.set(file, []);
    byFile.get(file)!.push(r);
  }
  for (const [file, list] of byFile) {
    let existing: TranslatedArticle[] = [];
    try {
      existing = JSON.parse(await readFile(file, "utf8")) as TranslatedArticle[];
    } catch {
      // new file
    }
    const merged = new Map(existing.map((r) => [r.url, r]));
    for (const r of list) merged.set(r.url, r);
    const ordered = [...merged.values()].sort(
      (a, b) => a.published.localeCompare(b.published) || a.url.localeCompare(b.url),
    );
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, JSON.stringify(ordered, null, 2) + "\n", "utf8");
  }
}

let pendingRecords: TranslatedArticle[] = [];

/**
 * Archive the drafts that failed their gates, in full.
 *
 * A gate that only records a pass/fail ratio cannot be audited: to know whether
 * the "too short" threshold is set correctly, you have to read a translation it
 * rejected and see whether the model actually dropped anything. Keeping the
 * text costs a few hundred KB and turns that question into a two-minute check.
 *
 * Rows are keyed by url+gate so repeated runs replace rather than accumulate.
 */
async function archiveRejects(
  failed: { item: BatchItem; outcomes: GateOutcome[]; entry?: BatchReplyEntry }[],
): Promise<void> {
  let prior: Record<string, unknown>[] = [];
  try {
    prior = JSON.parse(await readFile(REJECTS_PATH, "utf8")) as Record<string, unknown>[];
  } catch {
    // first rejection
  }
  const records = failed.map((f) => ({
    url: f.item.article.url,
    published: f.item.article.published,
    title_en: f.item.article.title,
    title_zh: f.entry?.title ?? null,
    content_en: f.item.article.content,
    content_zh: f.entry?.content ?? null,
    char_ratio: f.entry
      ? +(f.entry.content.length / f.item.article.content.length).toFixed(3)
      : null,
    failed_gates: f.outcomes
      .filter((o) => !o.passed)
      .map((o) => ({ gate: o.gate, detail: o.detail ?? null })),
    at: new Date().toISOString(),
  }));
  const merged = new Map<string, Record<string, unknown>>();
  for (const r of prior)
    merged.set(`${r.url}#${(r.failed_gates as { gate: string }[])?.[0]?.gate ?? ""}`, r);
  for (const r of records) merged.set(`${r.url}#${r.failed_gates[0]?.gate ?? ""}`, r);
  await writeFile(REJECTS_PATH, JSON.stringify([...merged.values()], null, 2) + "\n", "utf8");
}

for (const [batchIndex, batch] of batches.entries()) {
  const items: BatchItem[] = batch.map((article) => ({
    article,
    spans: findProtectedSpans(article.content, glossary),
  }));
  const terms = glossaryFor(
    batch.map((a) => a.title + "\n" + a.content),
    glossary,
  );

  const messages: ChatMessage[] = [
    { role: "system", content: systemPrompt(glossary) },
    { role: "user", content: userPrompt(items, terms) },
  ];

  let accepted = false;
  for (let attempt = 1; attempt <= maxAttempts && !accepted; attempt++) {
    let reply: string;
    try {
      reply = await callModel(messages);
    } catch (err) {
      if (err instanceof FatalError) {
        console.error(`\nFatal: ${err.message}`);
        console.error("Stopping — credentials or quota problem.");
        await saveRecords(pendingRecords);
        process.exit(1);
      }
      console.error(`  batch ${batchIndex + 1} attempt ${attempt}: ${(err as Error).message}`);
      continue;
    }

    if (lastUsage) {
      totalPrompt += lastUsage.prompt_tokens ?? 0;
      totalCompletion += lastUsage.completion_tokens ?? 0;
      totalCached += lastUsage.prompt_tokens_details?.cached_tokens ?? 0;
    }

    let entries: BatchReplyEntry[];
    try {
      entries = parseReply(reply);
    } catch (err) {
      console.error(`  batch ${batchIndex + 1} attempt ${attempt}: ${(err as Error).message}`);
      messages.push({ role: "assistant", content: reply });
      messages.push({
        role: "user",
        content: "That was not valid JSON. Return the required JSON object only.",
      });
      continue;
    }

    const byId = new Map(entries.map((e) => [e.id, e]));
    const gateReport: {
      item: BatchItem;
      ok: boolean;
      outcomes: GateOutcome[];
      entry?: BatchReplyEntry;
    }[] = [];

    for (const item of items) {
      const entry = byId.get(item.article.url);
      if (!entry) {
        gateReport.push({
          item,
          ok: false,
          outcomes: [{ gate: "missing", passed: false, detail: "article absent from reply" }],
        });
        continue;
      }
      const report = runGates({
        source: item.article.content,
        sourceTitle: item.article.title,
        translation: entry.content,
        translationTitle: entry.title,
        glossary,
        suppliedTerms: terms,
        spans: item.spans,
      });
      // Advisory outcomes are recorded but never fail an article.
      gateReport.push({ item, ok: report.passed, outcomes: allOutcomes(report), entry });
    }

    const failed = gateReport.filter((g) => !g.ok);
    if (failed.length === 0) {
      for (const g of gateReport) {
        pendingRecords.push({
          url: g.item.article.url,
          published: g.item.article.published,
          title_en: g.item.article.title,
          title_zh: g.entry!.title,
          content_en_chars: g.item.article.content.length,
          content_zh: g.entry!.content,
          glossary_used: terms,
          protected_spans: g.item.spans.map((s) => s.text),
          model: MODEL,
          attempts: attempt,
          translated_at: new Date().toISOString(),
          gates: g.outcomes.map((o) => ({ gate: o.gate, passed: o.passed, detail: o.detail })),
        });
      }
      translated += items.length;
      accepted = true;
      await saveRecords(pendingRecords.splice(0, pendingRecords.length));
      console.log(
        `[batch ${batchIndex + 1}/${batches.length}] ${items.length} articles ok (attempt ${attempt})`,
      );
    } else {
      console.warn(
        `  batch ${batchIndex + 1} attempt ${attempt}: ${failed.length}/${items.length} failed gates`,
      );
      for (const f of failed) {
        const blocking = f.outcomes.filter((o) => !o.passed && !o.advisory);
        const advisory = f.outcomes.filter((o) => !o.passed && o.advisory);
        console.warn(
          `    ${f.item.article.title.slice(0, 40)}: ${blocking.map((o) => `${o.gate}(${o.detail ?? ""})`).join(", ")}`,
        );
        for (const a of advisory) console.warn(`      note: ${a.detail}`);
      }
      if (attempt < maxAttempts) {
        messages.push({ role: "assistant", content: reply });
        messages.push({
          role: "user",
          content: failureHint([...new Set(failed.flatMap((f) => f.outcomes))]),
        });
      } else {
        for (const f of failed) {
          failures.push({
            url: f.item.article.url,
            published: f.item.article.published,
            error: f.outcomes
              .filter((o) => !o.passed)
              .map((o) => `${o.gate}: ${o.detail}`)
              .join("; "),
            gate: f.outcomes.find((o) => !o.passed)?.gate,
            at: new Date().toISOString(),
          });
        }
        // Keep the rejected text itself. Without it a gate can only be judged by
        // its own verdict — the one thing that cannot show whether it was right.
        await archiveRejects(failed);
        // Some articles in the batch may still be good; keep those.
        for (const g of gateReport.filter((x) => x.ok)) {
          pendingRecords.push({
            url: g.item.article.url,
            published: g.item.article.published,
            title_en: g.item.article.title,
            title_zh: g.entry!.title,
            content_en_chars: g.item.article.content.length,
            content_zh: g.entry!.content,
            glossary_used: terms,
            protected_spans: g.item.spans.map((s) => s.text),
            model: MODEL,
            attempts: attempt,
            translated_at: new Date().toISOString(),
            gates: g.outcomes.map((o) => ({ gate: o.gate, passed: o.passed, detail: o.detail })),
          });
        }
        translated += gateReport.filter((x) => x.ok).length;
        await saveRecords(pendingRecords.splice(0, pendingRecords.length));
      }
    }
  }

  if (pendingRecords.length) {
    await saveRecords(pendingRecords.splice(0, pendingRecords.length));
  }
}

await saveRecords(pendingRecords);

const existingFailures: TranslateFailure[] = await (async () => {
  try {
    return JSON.parse(await readFile(FAILURES_PATH, "utf8")) as TranslateFailure[];
  } catch {
    return [];
  }
})();
const failMap = new Map(existingFailures.map((f) => [f.url, f]));
for (const f of failures) failMap.set(f.url, f);
for (const record of done) failMap.delete(record);
await writeFile(
  FAILURES_PATH,
  JSON.stringify(
    [...failMap.values()].sort((a, b) => a.url.localeCompare(b.url)),
    null,
    2,
  ) + "\n",
  "utf8",
);

const secs = (Date.now() - started) / 1000;
console.log(`\nTranslated ${translated} article(s) in ${secs.toFixed(0)}s`);
console.log(
  `Tokens: ${totalPrompt.toLocaleString()} in (${totalCached.toLocaleString()} cached) / ${totalCompletion.toLocaleString()} out`,
);
console.log(`Failures this run: ${failures.length}, on record: ${failMap.size}`);
console.log(`Output: ${OUT_DIR}/<year>/<month>.json`);
if (failures.length) process.exitCode = 1;
