/**
 * Terminology rules, applied on top of the human review.
 *
 * The review answered "is this term worth fixing?" per entry. These rules answer
 * a different question the review could not: "when the same word appears inside
 * several terms, does it read the same way every time?" A glossary that fixes
 * `starport = 星港` but renders `Ocellus starport = 奥塞勒斯型太空港` has fixed
 * nothing that matters, because the conflict only shows up mid-article.
 *
 * Rules are data, not code paths, so they can be reviewed and replayed:
 *   - `rename`   force a term's Chinese rendering
 *   - `replace`  string substitution across every accepted rendering
 *
 * Run by finalize.ts before it writes terms-final.json.
 */

export interface RenameRule {
  term: string;
  zh: string;
  /** Why this rule exists — shown in the report so it is never a mystery. */
  reason: string;
}

export interface ReplaceRule {
  from: string;
  to: string;
  /** Restrict to these categories; omit for all. */
  categories?: string[];
  reason: string;
}

/**
 * Decisions taken directly from the reviewer.
 */
export const RENAMES: RenameRule[] = [
  {
    term: "Thargoid",
    zh: "塔族",
    reason:
      "Reviewer: prefers 塔族 throughout. It was inconsistent with the " +
      "already-accepted compounds (Thargoid Sensor = 塔族探测器, Second Thargoid War = 第二次塔族战争).",
  },
  {
    term: "Thargoids",
    zh: "塔族",
    reason: "Plural of Thargoid; same rendering.",
  },
  {
    term: "Marlinist",
    zh: "马林主义",
    reason: 'Reviewer: the "-ist" suffix depends on context and cannot be fixed, so drop 者.',
  },
  {
    term: "Marlinists",
    zh: "马林主义",
    reason: "Plural; same rendering.",
  },
  {
    term: "starport",
    zh: "星港",
    reason: "Reviewer: fix as 星港. Compound terms must follow.",
  },
  {
    term: "Supercruise",
    zh: "超巡",
    reason: "Reviewer: fix as 超巡, not 超级巡航.",
  },
  {
    term: "powers",
    zh: "势力",
    reason:
      "Reviewer: 领袖 names the holder, not the thing. A Power is one of the twelve " +
      "factions pledged to in Powerplay, so 势力 also matches Powerplay = 势力博弈. " +
      'Note the corpus has a second sense ("major/galactic powers" = the superpowers), ' +
      "where 国家 reads better; the translator must still judge that from context.",
  },
];

/**
 * Compounds that legitimately differ from their prefix term because the prefix
 * carries a different sense. Recorded so the consistency report stays useful —
 * without this, every one of these would be re-reported on every run and the
 * real problems would be buried.
 */
export const KNOWN_SEPARATE: { term: string; reason: string }[] = [
  {
    term: "Archon",
    reason: 'Also the title/name Delaine took ("the legend of Archon"); 20 standalone uses.',
  },
  { term: "Archon Delaine", reason: "Full name: surname transliterated, not the title." },
  { term: "Proteus", reason: "An Anaconda vessel (船名), unrelated to the Proteus Wave weapon." },
  {
    term: "Proteus Wave",
    reason: "The superweapon; shares the name of the Proteus but is a different thing.",
  },
  {
    term: "Distant Worlds",
    reason: "Base name of the expedition; numbered editions differ by prefix.",
  },
  { term: "Distant Worlds II", reason: "Second expedition — ordinal prefix." },
  { term: "Distant Worlds 3", reason: "Third expedition — ordinal prefix." },
  { term: "Panther Clipper", reason: "Base model; Mk II is a variant designation." },
  { term: "Panther Clipper Mk II", reason: "Variant; mark number prefixes the model name." },
  { term: "Corsair", reason: "Ship class (海盗级)." },
  { term: "Arch-Corsair", reason: "A rank in the Kumo Crew, not a ship." },
  { term: "Engineer", reason: "The role/profession." },
  {
    term: "Federal Navy Engineering Corps",
    reason: "Engineering corps is a unit name, not the Engineer profession.",
  },
  { term: "Colonia", reason: "The region." },
  { term: "Colonia Council", reason: "Governing body whose name contains the region name." },
  {
    term: "powers",
    reason:
      "A Powerplay faction (势力). Distinct from 国家 (superpower) and from the Powerplay game mode.",
  },
  {
    term: "Superpowers",
    reason:
      "The three superpowers only — rendered 国家 deliberately: 超级大国 reads as flippant in serious prose, and only these three qualify as states.",
  },
  {
    term: "Pilots Federation",
    reason: "Organisation name; 'Federation' inside it is not the superpower.",
  },
  { term: "Pilots’ Federation", reason: "Apostrophe variant of the same organisation." },
  { term: "Federation", reason: "The superpower." },
];

/**
 * `overcharge` in SCO describes the cause (over-charging enables the boost),
 * whereas Chinese 过载 reads as the damaging consequence, so the community says
 * 加速. Applied as a substring rule because SCO appears in several compounded
 * forms.
 */
export const REPLACES: ReplaceRule[] = [
  {
    from: "超巡加速",
    to: "超巡加速",
    reason: "no-op placeholder, kept for symmetry",
  },
  {
    from: "超级巡航过载",
    to: "超巡加速",
    reason: "Supercruise Overcharge = 超巡加速 (community wording).",
  },
  {
    from: "超级巡航",
    to: "超巡",
    reason: "Supercruise is fixed as 超巡; long form must not survive in compounds.",
  },
  {
    from: "太空港",
    to: "星港",
    reason: "starport is fixed as 星港; 太空港 must not appear.",
  },
  {
    from: "塔族族",
    to: "塔族",
    reason: "guard against double substitution",
  },
];

/**
 * Aegis naming.
 *
 * Verified against the corpus: Aegis Core (13 articles, HQ in Socho) and Aegis
 * Research (31 articles, Pleiades) are both divisions of Aegis, not independent
 * bodies — articles mention all three in the same piece, and the model's note
 * "distinct from Aegis" meant "a different division", not "unrelated".
 * So the whole family shares the 宙斯盾 stem.
 */
export const AEGIS_RENAMES: RenameRule[] = [
  {
    term: "Aegis",
    zh: "宙斯盾",
    reason: "Reviewer prefers 宙斯盾; it is the stem for the whole family.",
  },
  {
    term: "Aegis Core",
    zh: "宙斯盾核心",
    reason: "Division of Aegis (Socho HQ), so it takes the same stem.",
  },
  {
    term: "Aegis Research",
    zh: "宙斯盾研究部",
    reason: "Division of Aegis (Pleiades), same stem.",
  },
];

RENAMES.push(...AEGIS_RENAMES);

/** Applies substring rules to a rendering, in order. */
export function applyReplaces(zh: string, category: string): { zh: string; applied: string[] } {
  let out = zh;
  const applied: string[] = [];
  for (const rule of REPLACES) {
    if (rule.from === rule.to) continue;
    if (rule.categories && !rule.categories.includes(category)) continue;
    if (out.includes(rule.from)) {
      out = out.split(rule.from).join(rule.to);
      applied.push(`${rule.from} → ${rule.to}`);
    }
  }
  return { zh: out, applied };
}
