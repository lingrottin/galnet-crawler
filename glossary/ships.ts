/**
 * The fifty player-flyable ships, with the reviewer's own renderings.
 *
 * Supplied by the reviewer from the game; this list is authoritative and
 * overrides any ship name the model inferred from context (the model had
 * guessed "Diamondback Explorer = 响尾蛇探索者", which is simply wrong — the
 * ship is not a Sidewinder variant).
 *
 * Naming rule (reviewer's):
 *   rendering + 级, EXCEPT when the rendering already ends in a ship word
 *   (舰 / 船). "海盗船级" is the deliberate exception: 海盗船 alone is too
 *   generic to identify the Corsair specifically.
 *
 * Marks: a mark number is a PREFIX — "II 型毒蛇级", not "毒蛇级 II".
 *
 * Watch out for two near-collisions in Chinese that are different ships:
 *   Anaconda = 巨蟒级 / Python = 蟒蛇级   (one glyph apart, unrelated hulls)
 *   Krait Mk II = II 型毒蛇级 / Viper = 蝰蛇级 (both snake words)
 * Type-N hulls use 式 — "6 式运输舰".
 */
import type { FinalTerm } from "./finalize.ts";

interface ShipRow {
  en: string;
  zh: string;
  /** Alternative spellings that occur in prose. */
  aliases?: string[];
}

export const SHIPS: ShipRow[] = [
  { en: "Sidewinder Mk I", zh: "I 型响尾蛇级", aliases: ["Sidewinder"] },
  { en: "Eagle Mk II", zh: "II 型雄鹰级", aliases: ["Eagle"] },
  { en: "Hauler", zh: "运载者级" },
  { en: "Adder", zh: "极北蝰级" },
  { en: "Imperial Eagle", zh: "帝国雄鹰级" },
  { en: "Viper Mk III", zh: "III 型蝰蛇级", aliases: ["Viper"] },
  { en: "Cobra Mk III", zh: "III 型眼镜蛇级", aliases: ["Cobra"] },
  { en: "Viper Mk IV", zh: "IV 型蝰蛇级" },
  { en: "Diamondback Scout", zh: "菱斑侦查者级" },
  { en: "Cobra Mk IV", zh: "IV 型眼镜蛇级" },
  { en: "Type-6 Transporter", zh: "6 式运输舰", aliases: ["Type-6"] },
  { en: "Dolphin", zh: "海豚级" },
  { en: "Diamondback Explorer", zh: "菱斑探索者级" },
  { en: "Cobra Mk V", zh: "V 型眼镜蛇级" },
  { en: "Imperial Courier", zh: "帝国信使级" },
  { en: "Keelback", zh: "颈槽蛇级" },
  { en: "Asp Scout", zh: "角蝰侦查者级" },
  { en: "Vulture", zh: "鹫级" },
  { en: "Asp Explorer", zh: "角蝰探索者级" },
  { en: "Kestrel Mk II", zh: "II 型游隼级", aliases: ["Kestrel"] },
  { en: "Federal Dropship", zh: "联邦运兵舰" },
  { en: "Type-7 Transporter", zh: "7 式运输舰", aliases: ["Type-7"] },
  { en: "Mandalay", zh: "曼德勒级" },
  { en: "Alliance Chieftain", zh: "联盟首领级" },
  { en: "Federal Assault Ship", zh: "联邦袭击舰" },
  { en: "Imperial Clipper", zh: "帝国快船" },
  { en: "Alliance Crusader", zh: "联盟十字军级" },
  { en: "Alliance Challenger", zh: "联盟挑战者级" },
  { en: "Federal Gunship", zh: "联邦武装舰" },
  { en: "Krait Phantom", zh: "幻影蛇级" },
  { en: "Type-8 Transporter", zh: "8 式运输舰", aliases: ["Type-8"] },
  { en: "Krait Mk II", zh: "II 型毒蛇级", aliases: ["Krait"] },
  { en: "Orca", zh: "虎鲸级" },
  { en: "Fer-de-Lance", zh: "粗鳞矛头蝮级" },
  { en: "Mamba", zh: "曼巴蛇级" },
  { en: "Python", zh: "蟒蛇级" },
  { en: "Python Mk II", zh: "II 型蟒蛇级" },
  { en: "Type-11 Prospector", zh: "11 式探矿舰", aliases: ["Type-11"] },
  { en: "Lynx Highliner", zh: "猞猁级高级客轮", aliases: ["Lynx"] },
  { en: "Copperhead", zh: "铜头蝮级" },
  { en: "Type-9 Heavy", zh: "9 式重型运输舰", aliases: ["Type-9"] },
  { en: "Corsair", zh: "海盗船级" },
  { en: "Beluga Liner", zh: "白鲸级客轮", aliases: ["Beluga"] },
  { en: "Type-10 Defender", zh: "10 式护卫舰", aliases: ["Type-10"] },
  { en: "Anaconda", zh: "巨蟒级" },
  { en: "Federal Corvette", zh: "联邦护卫舰" },
  { en: "Caspian Explorer", zh: "里海探索者级" },
  { en: "Imperial Cutter", zh: "帝国切割者级" },
  { en: "Panther Clipper Mk II", zh: "II 型黑豹快船", aliases: ["Panther Clipper"] },
  { en: "Anaconda Mk II", zh: "II 型巨蟒级" },
];

/**
 * Ship-class entries in the glossary that this list deliberately supersedes.
 * Kept explicit so the override is reviewable rather than silent.
 */
export const SHIP_SUPERSEDES: Record<string, string> = {
  Sidewinder: "Sidewinder Mk I — mark prefix added",
  Kestrel: "Kestrel Mk II — mark prefix added",
  "Panther Clipper": "Panther Clipper Mk II — mark prefix added",
  "Diamondback Explorer": "the old 响尾蛇探索者 was wrong; the ship is 菱斑探索者级",
  "Type-11 Prospector": "11 式探矿舰 replaces 11 型勘探者 (式 for Type-N hulls, 舰 ending)",
  Corsair: "海盗船级 replaces 海盗级 (the old rendering read as the Arch-Corsair rank)",
};

/** Build FinalTerm rows for the ship list, preserving corpus statistics if known. */
export function shipTerms(
  knownByTerm: Map<
    string,
    { articles: number; yearSpread: number; firstYear: number; lastYear: number }
  >,
): FinalTerm[] {
  return SHIPS.map((s) => {
    const info =
      knownByTerm.get(s.en) ?? (s.aliases ?? []).map((a) => knownByTerm.get(a)).find(Boolean);
    return {
      term: s.en,
      zh: s.zh,
      category: "ship",
      articles: info?.articles ?? 0,
      yearSpread: info?.yearSpread ?? 0,
      firstYear: info?.firstYear ?? 0,
      lastYear: info?.lastYear ?? 0,
      aliases: s.aliases ?? [],
    };
  });
}
