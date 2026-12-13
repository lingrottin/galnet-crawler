/**
 * Render terms-final.json as a human-readable markdown table.
 *
 *   node tools/glossary_md.ts
 */
import { readFile } from "node:fs/promises";

const data = JSON.parse(await readFile("results/glossary/terms-final.json", "utf8"));

const byCat = new Map<string, any[]>();
for (const t of data.terms) {
  if (!byCat.has(t.category)) byCat.set(t.category, []);
  byCat.get(t.category)!.push(t);
}

const order = [
  "faction",
  "organisation",
  "species",
  "person",
  "place",
  "ship",
  "technology",
  "title",
  "jargon",
  "other",
];

const lines: string[] = [
  "# GalNet 最终术语表",
  "",
  `共 **${data.terms.length}** 条（含 ${Object.keys(data.lookup).length} 个可匹配写法）。`,
  "",
  `来源：${data.counts.accepted} 条人工接受 / ${data.counts.reviewed} 条审核；驳回 ${data.counts.rejected} 条。`,
  "",
];

for (const cat of order) {
  const list = byCat.get(cat);
  if (!list) continue;
  lines.push(`## ${cat}（${list.length}）`, "");
  lines.push("| 英文 | 中文 | 篇数 | 别名 |");
  lines.push("| --- | --- | ---: | --- |");
  for (const t of list) {
    lines.push(`| ${t.term} | ${t.zh} | ${t.articles} | ${t.aliases.join(", ") || ""} |`);
  }
  lines.push("");
}

await (
  await import("node:fs/promises")
).writeFile("results/glossary/terms-final.md", lines.join("\n"), "utf8");
console.log(`Wrote results/glossary/terms-final.md (${data.terms.length} terms)`);
