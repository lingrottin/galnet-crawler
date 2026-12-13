/**
 * Model pass: read each year's sample and propose glossary terms via tool call.
 *
 * The model is asked to do only what a model is good at — judging, from context,
 * whether a capitalised string is a proper noun in this universe (`Order` the
 * faction vs `order` the noun), and suggesting a Chinese rendering. Recall comes
 * from extract.ts; this stage decides.
 *
 *   TEN_HUB_API_KEY=... node glossary/discover.ts
 *   node glossary/discover.ts --model hy4-flash --candidates-limit 400
 *
 * Env: TEN_HUB_API_KEY (or OPENAI_API_KEY), optional TEN_HUB_BASE_URL.
 */
import { mkdir, readFile, writeFile } from "node:fs/promises";
import path from "node:path";
import { RESULTS_DIR } from "../lib.ts";
import { CANDIDATES_PATH } from "./extract.ts";
import { SAMPLE_PATH } from "./sample.ts";
import type { Candidate, Proposal } from "./types.ts";

const GLOSSARY_DIR = path.join(RESULTS_DIR, "glossary");
const OUT_PATH = path.join(GLOSSARY_DIR, "proposals.json");
const PER_YEAR_DIR = path.join(GLOSSARY_DIR, "proposals");

const BASE_URL = (
  process.env.TEN_HUB_BASE_URL ?? "https://tokenhub-intl.tencentcloudmaas.com/v1"
).replace(/\/+$/, "");
const API_KEY = process.env.TEN_HUB_API_KEY ?? process.env.OPENAI_API_KEY ?? "";
const MODEL = process.env.GLOSSARY_MODEL ?? "hy4-flash";

const SYSTEM = `You build a translation glossary for an Elite Dangerous news archive (GalNet, in-universe lore from years 3301-3312).

You will read one year's sampled articles. Identify strings that MUST be translated consistently, and report them with the submit_terms tool.

Only report entries that need a FIXED Chinese rendering: factions, organisations, ships, modules, systems, stations, alien species, titles, recurring in-universe jargon.

Do NOT report ordinary people's names. This archive is read in Chinese, where a Western surname carries no memory anchor, and the translator appends the original in parentheses anyway. Individual names, spokespeople, scientists, CEOs, one-off officials — skip them all. Do not report them even as low-priority entries.

Do NOT report place names either, for the same reason: systems (HIP 20277, LHS 3447, Lave), stations, planets. The one exception is a handful of load-bearing locations the text constantly refers to as civilisational anchors (the Sol system, Colonia). If a place is merely where an event happened, skip it.

Do NOT report: titles on their own (President, Senator, Admiral), ships, or ranks unless the string is inseparable from a specific organisation.

The twelve Powerplay leaders are already settled outside this process — do not report them.

Ordinary English that merely happens to be capitalised (sentence starts, "Order restored", "Data is correct") is NOT a glossary term. Set is_proper=false for those if you mention them at all.

Where a word is BOTH lore and ordinary ("Salvation" the movement, "Guardian" the alien race, "Order" a faction), judge from context. Only report the lore sense.

Player-facing game terminology (Frame Shift Drive, Supercruise, Thargoid, starport, megaship) should use the wording the Chinese community uses where you know it; otherwise choose a natural rendering and flag needs_review.

Do not invent terms that do not appear in the text.

Prefer the specific form the text uses: "Sirius Corporation", not just "Sirius".`;

const TOOL = {
  type: "function" as const,
  function: {
    name: "submit_terms",
    description: "Submit glossary terms found in the supplied articles.",
    parameters: {
      type: "object",
      properties: {
        terms: {
          type: "array",
          items: {
            type: "object",
            properties: {
              term: { type: "string", description: "The English term exactly as it appears." },
              is_proper: {
                type: "boolean",
                description: "True if this is a proper noun in this universe.",
              },
              category: {
                type: "string",
                enum: [
                  "faction",
                  "organisation",
                  "person",
                  "place",
                  "ship",
                  "technology",
                  "species",
                  "title",
                  "jargon",
                  "other",
                ],
              },
              suggested_zh: {
                type: "string",
                description: "Suggested Simplified Chinese rendering.",
              },
              rationale: { type: "string", description: "Why it needs a fixed translation." },
              needs_review: { type: "boolean", description: "True when a human should decide." },
              example: {
                type: "string",
                description: "Short verbatim excerpt containing the term.",
              },
            },
            required: [
              "term",
              "is_proper",
              "category",
              "suggested_zh",
              "rationale",
              "needs_review",
            ],
          },
        },
      },
      required: ["terms"],
    },
  },
};

interface ChatChoice {
  message: {
    content?: string | null;
    tool_calls?: { function: { name: string; arguments: string } }[];
  };
}

interface ChatResponse {
  choices?: ChatChoice[];
  error?: { message?: string };
}

const CATEGORIES = new Set([
  "faction",
  "organisation",
  "person",
  "place",
  "ship",
  "technology",
  "species",
  "title",
  "jargon",
  "other",
]);

/**
 * Categories the model is told to skip. Kept as a code-level filter as well, so
 * a model that ignores the instruction cannot flood the sheet: the twelve
 * Powerplay leaders are seeded by hand, everything else personal is noise.
 * "place" is filtered too — the translator parenthesises the original anyway.
 */
const SKIP_CATEGORIES = new Set(["person", "place"]);

/**
 * Validate the tool-call payload.
 *
 * The model has been observed returning `terms` as a JSON *string* rather than
 * an array; iterating that yields one entry per character, which once produced
 * 42,554 single-character "proposals". Everything is checked here so a malformed
 * reply can never reach the glossary.
 */
function normalizeProposals(raw: unknown): { proposals: Proposal[]; rejected: number } {
  let value = raw;
  if (typeof value === "string") {
    try {
      value = JSON.parse(value);
    } catch {
      return { proposals: [], rejected: 1 };
    }
  }
  if (!Array.isArray(value)) return { proposals: [], rejected: 1 };

  const out: Proposal[] = [];
  let rejected = 0;
  for (const item of value) {
    const o = item as Record<string, unknown> | null;
    if (!o || typeof o !== "object") {
      rejected++;
      continue;
    }
    const term = typeof o.term === "string" ? o.term.trim() : "";
    if (!term || term.length > 120 || !/[A-Za-z]/.test(term)) {
      rejected++;
      continue;
    }
    const category =
      typeof o.category === "string" && CATEGORIES.has(o.category) ? o.category : "other";
    out.push({
      term,
      is_proper: o.is_proper !== false,
      category: category as Proposal["category"],
      suggested_zh: typeof o.suggested_zh === "string" ? o.suggested_zh.trim() : "",
      rationale: typeof o.rationale === "string" ? o.rationale.trim() : "",
      needs_review: o.needs_review !== false,
      ...(typeof o.example === "string" && o.example.trim() ? { example: o.example.trim() } : {}),
    });
  }
  return { proposals: out, rejected };
}

/** Error that must not be retried (bad credentials, exhausted quota). */
class FatalError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "FatalError";
  }
}

async function callModel(messages: unknown[], attempt = 0): Promise<Proposal[]> {
  const maxAttempts = 4;
  try {
    const res = await fetch(`${BASE_URL}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json", Authorization: `Bearer ${API_KEY}` },
      body: JSON.stringify({
        model: MODEL,
        messages,
        tools: [TOOL],
        tool_choice: { type: "function", function: { name: "submit_terms" } },
        temperature: 0.2,
        // Without this the model deliberates until it hits the 64K output cap,
        // leaving no room for the tool call, and the year silently yields zero
        // terms (finish_reason: "length", reasoning_tokens: 65536).
        reasoning_effort: "none",
        max_tokens: 16_000,
      }),
      signal: AbortSignal.timeout(180_000),
    });

    if (!res.ok) {
      const body = await res.text();
      // 402 is quota exhaustion, 401/403 are credential problems: neither is
      // transient, so fail fast instead of burning four retries per year.
      if (res.status === 401 || res.status === 402 || res.status === 403) {
        throw new FatalError(`fatal HTTP ${res.status}: ${body.slice(0, 200)}`);
      }
      if ((res.status === 429 || res.status >= 500) && attempt + 1 < maxAttempts) {
        const wait = Math.min(30_000, 1000 * 2 ** attempt);
        console.warn(`  HTTP ${res.status}, retrying in ${wait}ms`);
        await new Promise((r) => setTimeout(r, wait));
        return callModel(messages, attempt + 1);
      }
      throw new Error(`HTTP ${res.status}: ${body.slice(0, 300)}`);
    }

    const data = (await res.json()) as ChatResponse & {
      usage?: {
        completion_tokens?: number;
        completion_tokens_details?: { reasoning_tokens?: number };
      };
    };
    if (data.error) throw new Error(data.error.message ?? "model error");

    const choice = data.choices?.[0];
    const finish = (choice as { finish_reason?: string } | undefined)?.finish_reason;
    if (finish === "length") {
      const reasoning = data.usage?.completion_tokens_details?.reasoning_tokens;
      throw new Error(
        `output truncated (finish_reason=length${reasoning ? `, ${reasoning} reasoning tokens` : ""}) — ` +
          "the model spent its budget deliberating and never called the tool",
      );
    }
    const call = choice?.message?.tool_calls?.find((c) => c.function.name === "submit_terms");
    if (call) {
      const parsed = JSON.parse(call.function.arguments) as { terms?: unknown };
      const { proposals, rejected } = normalizeProposals(parsed.terms);
      if (rejected > 0) console.warn(`  dropped ${rejected} malformed proposal(s)`);
      return proposals.filter((p) => !SKIP_CATEGORIES.has(p.category));
    }

    // Some deployments ignore tool_choice; accept a JSON body as fallback.
    const text = choice?.message?.content ?? "";
    const match = text.match(/\{[\s\S]*\}/);
    if (match) {
      const parsed = JSON.parse(match[0]) as { terms?: unknown };
      const { proposals, rejected } = normalizeProposals(parsed.terms);
      if (rejected > 0) console.warn(`  dropped ${rejected} malformed proposal(s)`);
      return proposals.filter((p) => !SKIP_CATEGORIES.has(p.category));
    }
    return [];
  } catch (err) {
    // A fatal error is terminal: retrying would only hide it behind 4 delays.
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

function userPrompt(
  year: number,
  articles: { published: string; title: string; content: string }[],
  candidates: Candidate[],
): string {
  const body = articles
    .map((a, i) => `--- Article ${i + 1} (${a.published}) ${a.title}\n${a.content}`)
    .join("\n\n");

  const seedList = candidates.length
    ? `\n\nFor reference, these capitalised strings are statistically frequent across the whole archive. Many are noise; ignore those. Tell us which are real glossary terms:\n${candidates
        .map((c) => `${c.term} (${c.articles} articles, ${c.firstYear}-${c.lastYear})`)
        .join("\n")}`
    : "";

  return `Year ${year}. Here are ${articles.length} sampled articles from that year:\n\n${body}${seedList}`;
}

// --- CLI ---------------------------------------------------------------------

if (import.meta.url === `file://${process.argv[1]}`) {
  if (!API_KEY) {
    console.error("No API key. Set TEN_HUB_API_KEY (or OPENAI_API_KEY).");
    process.exit(1);
  }

  const argOf = (name: string, fallback: number): number => {
    const i = process.argv.indexOf(name);
    return i >= 0 ? Number(process.argv[i + 1]) : fallback;
  };
  const candidatesLimit = argOf("--candidates-limit", 400);
  const onlyYear = process.argv.includes("--year") ? argOf("--year", 0) : null;

  const sample = JSON.parse(await readFile(SAMPLE_PATH, "utf8")) as {
    groups: { year: number; articles: { published: string; title: string; content: string }[] }[];
  };
  const candRaw = JSON.parse(await readFile(CANDIDATES_PATH, "utf8")) as {
    candidates: Candidate[];
  };

  // Seed the model with high-signal candidates. Ranking by raw frequency alone
  // favours generic nouns ("Data", "Order"); ranking by year-spread alone drops
  // the mid-frequency lore that updates introduce. Score both, plus a bonus when
  // a phrase appears as a stand-alone term (not only as a prefix of a longer one).
  const scored = candRaw.candidates
    .filter((c) => c.articles >= 2)
    .map((c) => ({
      c,
      score:
        Math.log2(1 + c.articles) * (1 + Math.log2(1 + c.yearSpread)) +
        (c.articles >= 5 && c.yearSpread >= 2 ? 1.5 : 0),
    }))
    .sort((a, b) => b.score - a.score);
  const seed = scored.slice(0, candidatesLimit).map((s2) => s2.c);

  // Each year is written to its own file. A previous version kept every year in
  // one array and filtered out "the years being redone" before appending — which
  // deleted all twelve years whenever a full run was started, losing completed
  // work. Per-year files make that class of mistake impossible.
  await mkdir(PER_YEAR_DIR, { recursive: true });
  const yearPath = (year: number): string => path.join(PER_YEAR_DIR, `${year}.json`);

  const loadYear = async (year: number): Promise<(Proposal & { year: number })[]> => {
    try {
      const parsed = JSON.parse(await readFile(yearPath(year), "utf8")) as {
        proposals: (Proposal & { year?: number })[];
      };
      return parsed.proposals.map((p) => ({ ...p, year }));
    } catch {
      return [];
    }
  };

  const saveYear = async (
    year: number,
    proposals: (Proposal & { year: number })[],
  ): Promise<void> => {
    await writeFile(
      yearPath(year),
      JSON.stringify(
        { year, generated_at: new Date().toISOString(), model: MODEL, proposals },
        null,
        2,
      ) + "\n",
      "utf8",
    );
  };

  const groups = onlyYear ? sample.groups.filter((g) => g.year === onlyYear) : sample.groups;

  for (const group of groups) {
    console.log(`\n=== ${group.year}: ${group.articles.length} articles ===`);
    try {
      const proposals = await callModel([
        { role: "system", content: SYSTEM },
        { role: "user", content: userPrompt(group.year, group.articles, seed) },
      ]);
      console.log(`  ${proposals.length} terms proposed`);
      // Never let an empty or tiny reply destroy a year that already succeeded.
      // One year legitimately yields ~30-100 terms; 0 or a handful means the
      // request went wrong, and the old file is worth more than the new one.
      if (proposals.length < 5) {
        const prior = await loadYear(group.year);
        if (prior.length >= 5) {
          console.warn(
            `  keeping ${prior.length} existing terms for ${group.year}; refusing to overwrite with ${proposals.length}`,
          );
          continue;
        }
      }
      if (proposals.length === 0) {
        console.warn(`  WARNING: year ${group.year} returned no terms — check finish_reason`);
      }
      const tagged = proposals.map((p) => ({ ...p, year: group.year }));
      await saveYear(group.year, tagged);
    } catch (err) {
      const message = (err as Error).message;
      console.error(`  FAILED for ${group.year}: ${message}`);
      if ((err as Error).name === "FatalError") {
        console.error("\nAborting: credentials or quota problem, remaining years would fail too.");
        process.exit(1);
      }
    }
  }

  // Rebuild the combined file from every per-year file on disk (not just the
  // years touched in this run), so a partial run never shrinks it.
  const combined: (Proposal & { year: number })[] = [];
  for (const group of sample.groups) combined.push(...(await loadYear(group.year)));
  await mkdir(path.dirname(OUT_PATH), { recursive: true });
  await writeFile(
    OUT_PATH,
    JSON.stringify(
      {
        generated_at: new Date().toISOString(),
        model: MODEL,
        candidates_seeded: seed.length,
        years: sample.groups.map((g) => g.year),
        proposals: combined,
      },
      null,
      2,
    ) + "\n",
    "utf8",
  );

  const perYear = new Map<number, number>();
  for (const p of combined) perYear.set(p.year, (perYear.get(p.year) ?? 0) + 1);
  console.log(`\nProposals on disk: ${combined.length}`);
  for (const g of sample.groups) {
    console.log(`  ${g.year}: ${perYear.get(g.year) ?? 0}`);
  }
  console.log(`\nWrote ${OUT_PATH} (${groups.length} year(s) refreshed this run)`);
}
