# AGENTS.md

## Project Overview

`galnet-crawler` is a TypeScript CLI suite for crawling the Elite Dangerous GalNet news archive,
rendering article bodies as Markdown, downloading and deduplicating images, building a terminology
glossary, and translating the archive into Simplified Chinese. The generated dataset powers
<https://galnet.cn>.

This is a single-package, ESM project with no development server or compilation step. Scripts run
directly with Node's native TypeScript type stripping. Runtime dependencies are `linkedom` and
`turndown`; `gpt-tokenizer` is used for cost estimates.

The code is GPL-3.0 licensed. Fetched GalNet text remains copyright Frontier Developments plc; do
not treat the generated corpus as original project content.

## Setup

Run commands from the repository root.

- Use a current Node.js release with native type stripping (verified with Node `v26.12.1`).
- Use pnpm `12.29.0`, as pinned in `package.json`.
- Install dependencies with `pnpm install --frozen-lockfile`.
- No database, local service, or environment file is required for the crawl pipeline.

For glossary discovery or translation, create the ignored local environment file:

```bash
cp .env.example glossary/.env
```

Set `TEN_HUB_API_KEY` in `glossary/.env`. Keep `TEN_HUB_BASE_URL` in the documented versioned form
without a trailing slash. Never commit `glossary/.env`, `.env`, or API keys.

Most corpus files under `results/` are ignored and are not present in a clean clone. The tracked
exceptions are:

- `glossary-review.json` — human review decisions used by finalization.
- `results/glossary/terms-final.json` — authoritative glossary consumed by translation.
- `results/glossary/terms-final.md` — readable glossary export.

Regenerate the ignored corpus before running commands that depend on it.

## Pipeline Commands

### Crawl and rendering

| Command          | Purpose                                                                             | Side effects                                                                                |
| ---------------- | ----------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------- |
| `pnpm index`     | Fetch GalNet year listings via `years_index.ts`.                                    | Network access; overwrites `results/<year>.json`.                                           |
| `pnpm aggregate` | Merge yearly listings, deduplicate by `article_url`, and sort via `aggregate.ts`.   | Writes `results/all.json`.                                                                  |
| `pnpm crawl`     | Crawl article pages and write monthly Markdown JSON via `page.ts`.                  | Network access; writes `results/markdown/`, image state, and `results/crawl_failures.json`. |
| `pnpm images`    | Inventory, download, verify, and content-address images via `images.ts`.            | Network access; writes `results/images/` and image map/file/failure JSON.                   |
| `pnpm no-images` | Build bannerless-article reports from crawled Markdown, falling back to `all.json`. | Overwrites `results/no-images.json` and `results/no-images.md`.                             |
| `pnpm build`     | Run the full sequence: index, aggregate, images, crawl, no-images.                  | Network access and all crawl-side outputs above.                                            |

Useful targeted forms:

```bash
node aggregate.ts --check
node page.ts --year 3309 --limit 50
node page.ts --retry-failed
node images.ts --verify-only
```

`aggregate.ts --check` reports without writing. `page.ts --retry-failed` retries only URLs listed in
`results/crawl_failures.json` and can overwrite a matching existing record, so use it deliberately.
`images.ts --verify-only` avoids downloads but may rewrite dirty image state.

### Glossary and translation

| Command                  | Purpose                                                                 | Requirements and side effects                                                                                                                                        |
| ------------------------ | ----------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `pnpm glossary:extract`  | Offline corpus-wide candidate extraction.                               | Requires crawled Markdown; writes `results/glossary/candidates.json`.                                                                                                |
| `pnpm glossary:sample`   | Create a deterministic stratified article sample.                       | Requires crawled Markdown; writes `results/glossary/sample.json`.                                                                                                    |
| `pnpm glossary:merge`    | Combine seeds, statistics, and proposals into review artifacts.         | Overwrites `results/glossary/terms.json`, `review.csv`, and `summary.md`.                                                                                            |
| `pnpm glossary:discover` | Ask the model to judge glossary candidates.                             | Requires extract/sample outputs and an API key; paid API call; writes per-year proposals and `results/glossary/proposals.json`.                                      |
| `pnpm glossary`          | Run extract, sample, discover, and merge.                               | Paid API call plus all glossary outputs above.                                                                                                                       |
| `pnpm glossary:final`    | Apply review decisions, terminology rules, aliases, and ship overrides. | Requires `results/glossary/terms.json`; overwrites tracked `results/glossary/terms-final.json`.                                                                      |
| `pnpm glossary:md`       | Export the final glossary as Markdown.                                  | Overwrites tracked `results/glossary/terms-final.md`.                                                                                                                |
| `pnpm translate`         | Translate not-yet-translated articles in resumable batches.             | Requires crawled Markdown, `terms-final.json`, and an API key; paid API call; writes `results/translated/`, `translate_failures.json`, and `translate_rejects.json`. |
| `pnpm cost`              | Estimate translation tokens and cost from crawled Markdown.             | Read-only; requires `results/markdown/`.                                                                                                                             |

`pnpm translate` loads `glossary/.env` through Node's `--env-file` option. The other pnpm glossary
scripts do not load that file automatically; export variables in the shell or invoke discovery
directly:

```bash
node --env-file=glossary/.env glossary/discover.ts
node --env-file=glossary/.env glossary/discover.ts --year 3309
node translate/run.ts --dry-run
node translate/run.ts --year 3309 --month 02 --limit 50
```

Discovery and translation accept `TEN_HUB_API_KEY` or `OPENAI_API_KEY`. Set the model with
`GLOSSARY_MODEL` or `TRANSLATE_MODEL`; translation defaults to `hy4-flash`. The `--model` example in
the discovery source comment is stale and is not parsed.

Do not run `pnpm build`, `pnpm glossary`, `pnpm glossary:discover`, or `pnpm translate` merely to
validate a code change. They access the network, overwrite generated data, and the
glossary/translation commands can consume API quota.

## Data Flow and State

- `years_index.ts` produces yearly listings; `aggregate.ts` merges them into `results/all.json`.
- `page.ts` parses article HTML with `linkedom`, calls `render.ts`, and writes
  `results/markdown/<published-year>/<month>.json`.
- `render.ts` is the HTML-to-Markdown boundary. It removes scripts/styles and all image-related
  markup so remote image URLs cannot enter archived article bodies.
- `imagestore.ts` maps source URLs to SHA-256 content hashes and deduplicates identical bytes.
  `images.ts` maintains the persistent image inventory and downloads missing content.
- `no_images.ts` derives the bannerless-article reports.
- `lib.ts` centralizes paths, atomic JSON writes, retries, rate limiting, HTTP access, index
  loading, and publication-date handling.
- `glossary/extract.ts` and `glossary/sample.ts` provide offline recall; `glossary/discover.ts` adds
  model judgments; `glossary/merge.ts` creates review artifacts; `glossary/finalize.ts` produces the
  authoritative glossary.
- `translate/run.ts` loads crawled Markdown and `terms-final.json`, batches articles, calls the
  model, applies `translate/gates.ts`, and checkpoints accepted translations by month.

Resume and overwrite behavior matters:

- The crawler indexes existing monthly files by URL and skips completed URLs. `--retry-failed`
  bypasses that skip.
- The translator treats any URL present in translated monthly files as complete. To redo an article,
  remove or replace its generated record explicitly.
- Discovery reruns selected years rather than skipping existing per-year proposal files.
- Many writers replace files directly. In particular, rerunning `glossary:merge` discards manual
  edits in generated `terms.json` and `review.csv`; make durable decisions in
  `glossary-review.json`, `glossary/rules.ts`, or `glossary/ships.ts` instead.

## Project Invariants

- GalNet groups articles by UTC+8. Use `publishedDate()` from `lib.ts`; do not substitute local time
  or plain UTC when deriving publication year/month/day.
- Article Markdown is prose-only. Keep remote image markup out of `render.ts` output and store
  images through the content-addressed image pipeline.
- Preserve galaxy designations character-for-character. Preserve numbers, dates, quantities,
  percentages, title content, and paragraph structure during translation.
- Use a space between Chinese characters and Latin letters or digits. Leave player handles
  untranslated.
- Proper nouns prefer semantic translation. Personal and place names normally retain the source in
  parentheses, except names already written in Chinese; glossary transliterations are not
  parenthesized unless they are personal or place names.
- Glossary discovery must not propose incidental personal names or place names. Sol and Colonia are
  explicit place-name exceptions, and Powerplay leaders are hand-seeded.
- Final glossary rules override seed/review renderings. Current fixed choices include Thargoid(s) =
  `塔族`, Supercruise = `超巡`, the Aegis family = `宙斯盾`, and starport compounds = `星港`.
- Ship renderings in `glossary/ships.ts` are authoritative, including mark prefixes, `式` for Type-N
  designations, named vessels versus classes, and Titan/Nomad technology terminology.
- Do not weaken translation gates to make output pass. Script/scaffolding, title, number,
  designation, structure, and spacing checks are blocking; glossary adherence and leftover-English
  checks are advisory.
- Keep `reasoning_effort: "none"` for model calls that support it. The configured `hy4-flash` model
  can otherwise exhaust its output budget on reasoning and return no translation.

## Testing and Validation

Run the existing test suite with:

```bash
pnpm test
```

`tools/hashtest.ts` uses a local fixture server and a temporary directory; it does not modify real
corpus data. It requires at least one `.webp` fixture under `results/images/`, so a clean clone must
generate or otherwise restore the ignored image corpus before the test can run.

There is no configured lint, formatter, type checker, coverage tool, or CI workflow. Node executes
TypeScript by stripping types and does not type-check it. For a syntax-only check:

```bash
node --check translate/run.ts
```

Safe read-only checks when their input data exists:

```bash
node aggregate.ts --check
node translate/run.ts --dry-run
node tools/audit.ts
```

After changing code, run `pnpm test` when its fixture prerequisite is available. Also run the
narrowest relevant offline or dry-run command; do not substitute a full network/API pipeline run for
tests.

## Code Style

- Use ESM imports with explicit `.ts` extensions and top-level `await` where appropriate.
- Match the existing style: two-space indentation, double quotes, semicolons, explicit
  interfaces/types, type-only imports, and private `#fields`.
- Stay within Node's type-stripping subset. Avoid enums, runtime namespaces, parameter properties,
  decorators, TSX, and path aliases that require transformation.
- Several CLI modules execute on import. Do not import them from tests or utilities unless that side
  effect is intentional.
- Keep CLI parsing consistent with the touched script, but do not assume unknown arguments are
  rejected or numeric arguments are validated.
- Prefer `writeJsonAtomic()` from `lib.ts` for new JSON outputs unless the command specifically
  needs direct-write semantics.

## Build, Deployment, and Repository Hygiene

- The `pnpm build` script is a data pipeline, not a production bundle. There is no deployment
  script, database migration, or CI configuration in this repository.
- Generated corpus publication and backups happen outside this codebase; do not add generated
  articles, images, translations, proposal files, or logs to commits.
- Keep secrets in ignored environment files only.
- Before submitting changes, run the available tests/checks and describe any corpus regeneration,
  glossary decision, or paid API impact.
- Do not create commits unless requested.
