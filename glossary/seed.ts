/**
 * Terms settled before any model reading.
 *
 * GalNet is news prose, so game-mechanics vocabulary is RARE in it: "Frame Shift
 * Drive" appears in only 6 articles, "Supercruise" in 3, and "megaship" is
 * lowercase throughout (so capitalisation-based extraction never sees it at
 * all). Frequency ranking therefore cannot be trusted to surface them — this
 * list is where they come from.
 *
 * Chinese renderings follow the game's own localisation where it is known.
 * `needs_review: false` means we are confident enough to skip the human pass.
 */
import type { TermCategory } from "./types.ts";

export interface SeedTerm {
  term: string;
  zh: string;
  category: TermCategory;
  note: string;
  needs_review: boolean;
}

export const SEED_GLOSSARY: SeedTerm[] = [
  // --- game mechanics / UI vocabulary ---------------------------------------
  {
    term: "GalNet",
    zh: "银河系新闻",
    category: "organisation",
    note: "游戏内新闻网络；亦可直接保留 GalNet",
    needs_review: true,
  },
  {
    term: "Frame Shift Drive",
    zh: "空间折叠引擎",
    category: "technology",
    note: "官方中文，简称 FSD",
    needs_review: false,
  },
  {
    term: "Supercruise",
    zh: "超级巡航",
    category: "technology",
    note: "官方中文，简称超巡",
    needs_review: false,
  },
  { term: "hyperspace", zh: "超空间", category: "technology", note: "", needs_review: false },
  { term: "starport", zh: "星港", category: "jargon", note: "大型空间站", needs_review: false },
  {
    term: "megaship",
    zh: "巨舰",
    category: "jargon",
    note: "原文全小写，故不会出现在大写短语统计里",
    needs_review: true,
  },
  { term: "outpost", zh: "前哨站", category: "jargon", note: "", needs_review: true },
  { term: "Fleet Carrier", zh: "舰队航母", category: "technology", note: "", needs_review: true },
  {
    term: "Community Goal",
    zh: "社区目标",
    category: "jargon",
    note: "游戏活动机制",
    needs_review: false,
  },
  {
    term: "Powerplay",
    zh: "势力博弈",
    category: "jargon",
    note: "游戏机制，亦有译作「权力博弈」",
    needs_review: true,
  },
  {
    term: "Engineer",
    zh: "工程师",
    category: "jargon",
    note: "指游戏中的改装工程师时",
    needs_review: true,
  },
  { term: "bounty", zh: "赏金", category: "jargon", note: "", needs_review: false },
  { term: "credit", zh: "信用点", category: "jargon", note: "游戏货币 CR", needs_review: false },
  { term: "SRV", zh: "地面侦察车", category: "technology", note: "", needs_review: true },

  // --- species / factions ---------------------------------------------------
  { term: "Thargoid", zh: "盗贼", category: "species", note: "官方中文译名", needs_review: false },
  { term: "Thargoids", zh: "盗贼", category: "species", note: "复数", needs_review: false },
  {
    term: "Guardian",
    zh: "守护者",
    category: "species",
    note: "远古外星种族",
    needs_review: false,
  },
  {
    term: "Federation",
    zh: "联邦",
    category: "faction",
    note: "三大超级势力之一",
    needs_review: false,
  },
  {
    term: "Empire",
    zh: "帝国",
    category: "faction",
    note: "三大超级势力之一",
    needs_review: false,
  },
  {
    term: "Alliance",
    zh: "联盟",
    category: "faction",
    note: "三大超级势力之一",
    needs_review: false,
  },
  {
    term: "Pilots Federation",
    zh: "飞行员联盟",
    category: "organisation",
    note: "",
    needs_review: false,
  },
  { term: "Aegis", zh: "埃癸斯", category: "organisation", note: "反盗贼组织", needs_review: true },
  {
    term: "Sirius Corporation",
    zh: "天狼星公司",
    category: "organisation",
    note: "",
    needs_review: false,
  },
  {
    term: "NMLA",
    zh: "NMLA",
    category: "organisation",
    note: "全称 Neo-Marlinist Liberation Army，建议保留缩写",
    needs_review: true,
  },

  // --- places ---------------------------------------------------------------
  { term: "Sol", zh: "太阳系", category: "place", note: "人类母星系", needs_review: false },
  { term: "Colonia", zh: "科洛尼亚", category: "place", note: "", needs_review: false },
  { term: "Pleiades", zh: "昴星团", category: "place", note: "", needs_review: true },

  // --- Powerplay leaders ------------------------------------------------------
  // Exactly the twelve powers a player can pledge to. These need a fixed
  // rendering because they recur for years; incidental people mentioned once or
  // twice do not, and a Chinese reader has no memory anchor for them anyway.
  // Transliterations are suggestions — flag for review rather than trust blindly.
  {
    term: "Aisling Duval",
    zh: "艾斯林·杜瓦尔",
    category: "person",
    note: "Powerplay 领袖（帝国）",
    needs_review: true,
  },
  {
    term: "Arissa Lavigny-Duval",
    zh: "阿里萨·拉维尼-杜瓦尔",
    category: "person",
    note: "Powerplay 领袖（帝国，现任皇帝）",
    needs_review: true,
  },
  {
    term: "Denton Patreus",
    zh: "登顿·帕特雷乌斯",
    category: "person",
    note: "Powerplay 领袖（帝国）",
    needs_review: true,
  },
  {
    term: "Zemina Torval",
    zh: "泽米娜·托瓦尔",
    category: "person",
    note: "Powerplay 领袖（帝国）",
    needs_review: true,
  },
  {
    term: "Edmund Mahon",
    zh: "埃德蒙·马洪",
    category: "person",
    note: "Powerplay 领袖（联盟）",
    needs_review: true,
  },
  {
    term: "Nakato Kaine",
    zh: "纳卡托·凯恩",
    category: "person",
    note: "Powerplay 领袖（联盟）",
    needs_review: true,
  },
  {
    term: "Li Yong-Rui",
    zh: "李永瑞",
    category: "person",
    note: "Powerplay 领袖（天狼星公司）",
    needs_review: true,
  },
  {
    term: "Felicia Winters",
    zh: "费利西亚·温特斯",
    category: "person",
    note: "Powerplay 领袖（联邦）",
    needs_review: true,
  },
  {
    term: "Zachary Hudson",
    zh: "扎卡里·哈德森",
    category: "person",
    note: "Powerplay 领袖（联邦）",
    needs_review: true,
  },
  {
    term: "Jerome Archer",
    zh: "杰罗姆·阿彻",
    category: "person",
    note: "Powerplay 领袖（联邦）",
    needs_review: true,
  },
  {
    term: "Archon Delaine",
    zh: "阿尔康·德莱恩",
    category: "person",
    note: "Powerplay 领袖（海盗）",
    needs_review: true,
  },
  {
    term: "Pranav Antal",
    zh: "普拉纳夫·安塔尔",
    category: "person",
    note: "Powerplay 领袖（乌托邦）",
    needs_review: true,
  },
  {
    term: "Yuri Grom",
    zh: "尤里·格罗姆",
    category: "person",
    note: "Powerplay 领袖（独立）",
    needs_review: true,
  },

  // --- titles ---------------------------------------------------------------
  { term: "Commander", zh: "指挥官", category: "title", note: "对玩家的称呼", needs_review: false },
  { term: "Emperor", zh: "皇帝", category: "title", note: "", needs_review: false },
  { term: "Senator", zh: "参议员", category: "title", note: "", needs_review: false },
  { term: "President", zh: "总统", category: "title", note: "", needs_review: false },
  { term: "Prime Minister", zh: "首相", category: "title", note: "", needs_review: false },
];
