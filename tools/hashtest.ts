/**
 * Self-checks for the image store and the Markdown renderer.
 *
 * Runs against a local fixture server and touches no real data:
 *   node tools/hashtest.ts
 */
import { readdirSync, readFileSync } from "node:fs";
import { mkdtemp, rm } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import path from "node:path";
import { parseHTML } from "linkedom";
import { ImageStore } from "../imagestore.ts";
import { RateLimiter } from "../lib.ts";
import { renderBody } from "../render.ts";

let failures = 0;
const check = (label: string, ok: boolean, detail = ""): void => {
  console.log(`${ok ? "PASS" : "FAIL"}  ${label}${detail ? ` — ${detail}` : ""}`);
  if (!ok) failures++;
};

// A real WebP from the crawl, served for every path so hashes must collide.
const imageDir = "results/images";
const fixtureName = readdirSync(imageDir).find((f) => f.endsWith(".webp"));
if (!fixtureName) throw new Error("no .webp fixture in results/images");
const fixture = readFileSync(path.join(imageDir, fixtureName));

const server = createServer((_req, res) => {
  res.writeHead(200, { "content-type": "image/webp" });
  res.end(fixture);
});
await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
const port = (server.address() as { port: number }).port;
const base = `http://127.0.0.1:${port}`;

try {
  // --- stage 1 + 2: URL de-dup, then SHA-256 de-dup -------------------------
  const dir = await mkdtemp(path.join(tmpdir(), "galnet-images-"));
  const store = await ImageStore.load(dir);
  const limiter = new RateLimiter(20);

  const urls = [`${base}/a.webp`, `${base}/b.webp`, `${base}/c.webp?x=1`, `${base}/d.webp`];
  const hashes = [];
  for (const url of urls) hashes.push(await store.ensure(url, limiter, 2));

  check(
    "identical bytes share one hash",
    new Set(hashes).size === 1,
    `${new Set(hashes).size} hash(es)`,
  );

  // Re-requesting a known URL must not hit the network again.
  const before = store.stats;
  await store.ensure(urls[0], limiter, 2);
  check("already-mapped URL is served from the map", store.stats.files === before.files);

  await store.save();
  const binaries = readdirSync(dir).filter((f) => !f.endsWith(".json"));
  check("one file on disk for four URLs", binaries.length === 1, binaries.join(", "));
  check("file is named by its hash", binaries[0].startsWith(hashes[0]), binaries[0]);

  const map = JSON.parse(readFileSync(path.join(dir, "image_map.json"), "utf8"));
  check("map holds all four URLs", Object.keys(map).length === 4);
  const files = JSON.parse(readFileSync(path.join(dir, "image_files.json"), "utf8"));
  check("sources list records every URL", files[hashes[0]].sources.length === 4);

  await rm(dir, { recursive: true, force: true });

  // --- Markdown rendering ---------------------------------------------------
  const { document } = parseHTML(`<html><body>
    <p>Intro paragraph.</p>
    <p>Second paragraph with &amp; an entity.</p>
    <h2>Sub heading</h2>
    <ul><li>one</li><li>two</li></ul>
    <blockquote>A quote.</blockquote>
    <pre><code>let x = 1;</code></pre>
  </body></html>`);
  const content = renderBody(document.querySelector("body") as unknown as Element);

  check(
    "paragraphs become blank-line separated",
    content.includes("Intro paragraph.\n\nSecond paragraph"),
  );
  check("entities are decoded", content.includes("& an entity"));
  check("heading survives", content.includes("## Sub heading"));
  check("list items survive", /^-\s+one$/m.test(content) && /^-\s+two$/m.test(content), content);
  check("blockquote survives", content.includes("> A quote"));
  check("code block survives", content.includes("let x = 1;"));

  // Hard breaks are the reason Markdown alone suffices: <br> must survive.
  const br = parseHTML(`<html><body><p>line one<br>line two</p></body></html>`);
  const brContent = renderBody(br.document.querySelector("body") as unknown as Element);
  check(
    "hard break preserved as two-space newline",
    brContent === "line one  \nline two",
    JSON.stringify(brContent),
  );

  // Bodies are prose only by design: no image markup may ever appear.
  const withImage = parseHTML(
    `<html><body><p>Text</p><img src="${base}/x.webp" alt="stray"></body></html>`,
  );
  const stray = renderBody(withImage.document.querySelector("body") as unknown as Element);
  check("stray <img> leaves no Markdown image", !stray.includes("!["));
  check("renderer emits no remote URLs", !stray.includes("http"));
} finally {
  server.close();
}

console.log(failures === 0 ? "\nAll checks passed." : `\n${failures} check(s) failed.`);
process.exitCode = failures === 0 ? 0 : 1;
