/**
 * HTML body -> Markdown.
 *
 * GalNet article bodies are prose only: no images, no headings, no lists — just
 * <p> elements, with the occasional <br> for a hard line break. Markdown captures
 * everything they contain, so this is the only representation stored.
 *
 * Kept separate from page.ts so it can be tested without touching the network
 * (see tools/hashtest.ts).
 */
import TurndownService from "turndown";

const turndown = new TurndownService({
  headingStyle: "atx",
  hr: "---",
  bulletListMarker: "-",
  codeBlockStyle: "fenced",
  emDelimiter: "*",
  strongDelimiter: "**",
  linkStyle: "inlined",
});

turndown.remove(["script", "style", "noscript"]);

// GalNet bodies never carry images. A blanket rule (rather than turndown.remove,
// which the built-in image rule overrides) keeps any stray image out of the
// archive, so a remote URL can never leak into the output.
turndown.addRule("noImages", {
  filter: ["img", "picture", "figure", "source"],
  replacement: () => "",
});

/**
 * Render `body` to Markdown.
 *
 * Paragraphs are separated by a blank line; <br> becomes Markdown's hard break
 * (two trailing spaces), which preserves the line structure exactly.
 */
export function renderBody(body: Element): string {
  return turndown.turndown(body as unknown as HTMLElement).trim();
}
