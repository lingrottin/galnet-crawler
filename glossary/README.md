# Glossary harness

Builds the term list the translator must obey, _before_ translating anything.

## Why sampling alone is not enough

Measuring the archive (3,416 articles, 3.98M chars) showed the naive plan — "hand 25 articles per
year to a model, ask what terms it sees" — has a coverage hole exactly where new lore lives:

| Occurrences in corpus | Terms | Chance the sample misses it |
| --------------------- | ----: | --------------------------: |
| 50+                   |   239 |                          1% |
| 20–49                 |   491 |                         15% |
| 10–19                 |   860 |                         36% |
| 5–9                   | 1,628 |                         59% |
| 2–4                   | 6,682 |                         82% |

Terms introduced by a game update sit in that hole: `Proteus Wave` (48 articles, first seen 3308),
`Detection Bureau` (41, 3307), `Thargoid Titans` (26, 3309). A 300-article sample either misses them
or attests them once, and a model asked to judge a single occurrence has no way to know it is a
recurring term.

Two more traps that only showed up by measuring:

- **Game-mechanics vocabulary is rare in news prose.** `Frame Shift Drive` appears in 6 articles,
  `Supercruise` in 3. Frequency ranking will never surface them, so they live in `seed.ts` instead.
- **Lowercase jargon is invisible to capitalisation.** `megaship` (331 articles), `starport` (542),
  `outpost` (195) never appear capitalised.
- **Some terms appear only in titles.** `Community Goal` is in 146 titles and 0 bodies. Extraction
  and the lowercase census both scan titles.

So the pipeline splits recall from judgment:

```
extract.ts   recall over the WHOLE corpus, offline, no API      -> ~10.6k candidates
sample.ts    300 articles, stratified by year and month        -> what the model reads
discover.ts  model judges candidates + sample via tool call    -> proposals + zh
merge.ts     combine with seed.ts, emit human review sheet     -> terms.json
```

## Usage

```bash
node glossary/extract.ts            # offline candidate census      (no API)
node glossary/sample.ts             # 25 per year, seeded/stratified (no API)
node glossary/merge.ts              # seed-only glossary + review     (no API)

# needs a key:
TEN_HUB_API_KEY=... node glossary/discover.ts --model hy4-flash
node glossary/merge.ts              # now includes model proposals
```

`discover.ts` defaults to the TokenHub OpenAI-compatible endpoint and takes `TEN_HUB_BASE_URL` to
point elsewhere (a trailing slash is tolerated). The key can live in `glossary/.env` and be loaded
with `node --env-file=glossary/.env`.

Each year writes its own file under `results/glossary/proposals/<year>.json`, and the combined
`proposals.json` is rebuilt from all twelve at the end. `--year 3309` therefore redoes one year
without touching the others. Auth (401/403) and quota (402) failures abort immediately instead of
burning retries.

### Two failure modes found the hard way

**Reasoning eats the whole budget.** `hy4-flash` will deliberate until it hits the 64,000-token
output cap (`finish_reason: "length"`, `reasoning_tokens: 65536`), leaving nothing for the tool
call, so a year silently yields zero terms. Sending `reasoning_effort: "none"` fixes it; the code
now also treats `finish_reason: "length"` as an error instead of submitting an empty list.

**A shared output array is not resumable.** An earlier version filtered "years being redone" out of
the in-memory array before appending; a full run redoes every year, so it deleted all twelve.
Per-year files, plus a guard that refuses to overwrite a year with fewer than five terms, make both
mistakes impossible.

## Human review

`results/glossary/summary.md` is the decision surface — terms are ranked with `needs_review` first,
then by article count. `results/glossary/review.csv` is the same data as a spreadsheet.

Both `suggested_zh` and `rationale` are _proposals_. Overwrite `final_zh` in the CSV (or edit
`terms.json`) and re-run the translator; terms are only authoritative once a human has touched them.

## What the model is told not to propose

- **Personal names.** A Chinese reader has no memory anchor for a Western surname, and the
  translator parenthesises the original anyway, so incidental people are deliberately not fixed. The
  twelve Powerplay leaders — the ones a player can pledge to — are seeded by hand in `seed.ts`
  instead.
- **Place names.** Systems and stations are where an event happened, not terms. Sol and Colonia are
  the exceptions, for the same reason they matter in the game.

Both rules are enforced in the prompt _and_ in code (`SKIP_CATEGORIES`), because a model that
ignores the instruction would otherwise reintroduce them.

## Notes on the model choice

The model's job here is deliberately narrow: given context for each candidate, decide whether the
string is a proper noun in this universe. `Order` (492 occurrences), `Data` (1,278), `Civil` (957),
`Power` (388) are all both lore terms and ordinary words, which is where a model is genuinely better
than a regex and a human is better than both on the final call.

Recall is not the model's job, so a cheap model is the right choice: missed recall is caught by the
offline census, and the only failure mode is misclassification, which the human pass covers.
