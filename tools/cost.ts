#!/usr/bin/env node
/**
 * Project the cost of translating the whole archive with an LLM.
 *
 * The token figures are measured from this archive, not guessed:
 *   - source body tokens counted with o200k_base (gpt-tokenizer)
 *   - Chinese output ratio measured on a real translated sample
 *
 * Usage:
 *   node tools/cost.ts [--shrink 0.60] [--in-price 0.4] [--out-price 1.6]
 */
import { readdirSync, readFileSync } from "node:fs";
import path from "node:path";
import { encode } from "gpt-tokenizer";

const arg = (name: string, fallback: number): number => {
  const i = process.argv.indexOf(name);
  return i >= 0 ? Number(process.argv[i + 1]) : fallback;
};

// Measured: Chinese renderings run ~0.80 tokens per (non-space) character.
const ZH_TOKENS_PER_CHAR = 0.797;
// How much shorter the Chinese text is than the English it renders.
const shrink = arg("--shrink", 0.6);
const inPrice = arg("--in-price", 0.4); // USD per 1M input tokens
const outPrice = arg("--out-price", 1.6); // USD per 1M output tokens
const withGlossary = !process.argv.includes("--no-glossary");

let articles = 0;
let srcTokens = 0;
let srcChars = 0;
let titleTokens = 0;

for (const year of readdirSync("results/markdown").filter((d) => /^\d{4}$/.test(d))) {
  for (const file of readdirSync(path.join("results/markdown", year)).filter((f) =>
    f.endsWith(".json"),
  )) {
    for (const r of JSON.parse(readFileSync(path.join("results/markdown", year, file), "utf8"))) {
      articles++;
      srcTokens += encode(r.content).length;
      srcChars += r.content.length;
      titleTokens += encode(r.title).length;
    }
  }
}

const outTokens = Math.round(srcChars * shrink * ZH_TOKENS_PER_CHAR);
const promptOverhead = withGlossary ? 150 : 63; // system prompt [+ glossary]
const overheadTokens = promptOverhead * articles;

const totalIn = srcTokens + overheadTokens;
const totalOut = outTokens + articles * 3; // ~3 tokens of wrapper per reply

const cost = (t: number, p: number): number => (t / 1e6) * p;
const inCost = cost(totalIn, inPrice);
const outCost = cost(totalOut, outPrice);

const fmt = (n: number): string => n.toLocaleString("en-US");
const usd = (n: number): string => `$${n.toFixed(2)}`;

console.log(`articles:             ${fmt(articles)}`);
console.log(`source tokens:        ${fmt(srcTokens)} (bodies) + ${fmt(titleTokens)} (titles)`);
console.log(`source characters:    ${fmt(srcChars)}`);
console.log(
  `chinese output est.:  ${fmt(outTokens)} tokens  (shrink ${(shrink * 100).toFixed(0)}%, ${ZH_TOKENS_PER_CHAR} tok/char)`,
);
console.log(`prompt overhead:      ${fmt(overheadTokens)} tokens (${promptOverhead}/article)`);
console.log();
console.log(`TOTAL INPUT:          ${fmt(totalIn)} tokens`);
console.log(`TOTAL OUTPUT:         ${fmt(totalOut)} tokens`);
console.log();
console.log(`input  @ $${inPrice}/M:  ${usd(inCost)}`);
console.log(`output @ $${outPrice}/M: ${usd(outCost)}`);
console.log(`TOTAL:                  ${usd(inCost + outCost)}`);
