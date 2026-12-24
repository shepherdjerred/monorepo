import { z } from "zod";

export const CategoryTagColorSchema = z.enum([
  "NONE",
  "AMBER",
  "GREEN",
  "BLUE",
  "RED",
  "GRAY",
]);
export type CategoryTagColor = z.infer<typeof CategoryTagColorSchema>;

export const CategoryActionSchema = z.enum(["OFF", "HIDE", "DIM", "TAG"]);
export type CategoryAction = z.infer<typeof CategoryActionSchema>;

export const CategoryThresholdSchema = z.enum(["STRICT", "BALANCED", "BROAD"]);
export type CategoryThreshold = z.infer<typeof CategoryThresholdSchema>;

export const FolderSortModeSchema = z.enum(["TOP", "CHRONO", "NEW"]);
export type FolderSortMode = z.infer<typeof FolderSortModeSchema>;

export const XMirrorPreferenceSchema = z.enum([
  "original",
  "xcancel",
  "fxtwitter",
]);
export type XMirrorPreference = z.infer<typeof XMirrorPreferenceSchema>;

export const THRESHOLD_MIN_PROBABILITY: Readonly<
  Record<CategoryThreshold, number>
> = {
  STRICT: 0.8,
  BALANCED: 0.5,
  BROAD: 0.3,
};

export const MAX_CUSTOM_CATEGORIES_PER_ACCOUNT = 10;
export const MAX_CUSTOM_CATEGORY_PROMPT_CHARS = 240;
export const MAX_CUSTOM_FOLDERS_PER_ACCOUNT = 5;
export const MAX_BACKFILLS_PER_HOUR = 3;

export const BUDGET_WARN_USD = 16;
export const BUDGET_PAUSE_CUSTOM_USD = 18;
export const BUDGET_PAUSE_ALL_USD = 19.5;
export const BUDGET_HARD_CAP_USD = 20;

export type PresetCategoryDefinition = {
  readonly id: string;
  readonly slug: string;
  readonly name: string;
  readonly shortLabel: string;
  readonly promptText: string;
  readonly defaultColor: CategoryTagColor;
  readonly position: number;
};

export const PRESET_CATEGORIES: readonly PresetCategoryDefinition[] = [
  {
    id: "preset:ai-llms",
    slug: "ai-llms",
    name: "AI & LLMs",
    shortLabel: "AI",
    promptText:
      "This Hacker News submission is primarily about artificial intelligence, large language models, generative AI, machine learning models, AI coding agents, or AI labs and products.",
    defaultColor: "AMBER",
    position: 0,
  },
  {
    id: "preset:politics-policy",
    slug: "politics-policy",
    name: "Politics & Policy",
    shortLabel: "Politics",
    promptText:
      "This Hacker News submission is primarily about government policy, elections, politicians, geopolitics, regulation, legislation, or partisan political commentary.",
    defaultColor: "RED",
    position: 1,
  },
  {
    id: "preset:crypto-web3",
    slug: "crypto-web3",
    name: "Crypto & Web3",
    shortLabel: "Crypto",
    promptText:
      "This Hacker News submission is primarily about cryptocurrency, Bitcoin, Ethereum, blockchains, NFTs, DeFi, or Web3 protocols and exchanges.",
    defaultColor: "AMBER",
    position: 2,
  },
  {
    id: "preset:startups-vc",
    slug: "startups-vc",
    name: "Startups & VC",
    shortLabel: "Startups",
    promptText:
      "This Hacker News submission is primarily about startup fundraising, venture capital, Y Combinator, founder essays, acquisitions, or startup business strategy.",
    defaultColor: "BLUE",
    position: 3,
  },
  {
    id: "preset:security-privacy",
    slug: "security-privacy",
    name: "Security & Privacy",
    shortLabel: "Security",
    promptText:
      "This Hacker News submission is primarily about cybersecurity, vulnerabilities, CVEs, cryptography, reverse engineering, surveillance, or digital privacy.",
    defaultColor: "RED",
    position: 4,
  },
  {
    id: "preset:systems-low-level",
    slug: "systems-low-level",
    name: "Systems & Low-Level",
    shortLabel: "Systems",
    promptText:
      "This Hacker News submission is primarily about operating systems, kernels, databases, distributed systems, compilers, networking, Rust, C, C++, or hardware performance engineering.",
    defaultColor: "GREEN",
    position: 5,
  },
  {
    id: "preset:programming-devtools",
    slug: "programming-devtools",
    name: "Programming & DevTools",
    shortLabel: "DevTools",
    promptText:
      "This Hacker News submission is primarily about software engineering, programming languages, CLI tools, editors, testing, version control, or developer tooling.",
    defaultColor: "BLUE",
    position: 6,
  },
  {
    id: "preset:web-frontend",
    slug: "web-frontend",
    name: "Web & Frontend",
    shortLabel: "Web",
    promptText:
      "This Hacker News submission is primarily about web browsers, HTML, CSS, JavaScript, TypeScript, frontend frameworks, WebAssembly, or web design and accessibility.",
    defaultColor: "BLUE",
    position: 7,
  },
  {
    id: "preset:science-hardware",
    slug: "science-hardware",
    name: "Science & Hardware",
    shortLabel: "Science",
    promptText:
      "This Hacker News submission is primarily about scientific research, physics, biology, medicine, spaceflight, electronics, semiconductors, or physical engineering.",
    defaultColor: "GREEN",
    position: 8,
  },
  {
    id: "preset:careers-workplace",
    slug: "careers-workplace",
    name: "Careers & Workplace",
    shortLabel: "Careers",
    promptText:
      "This Hacker News submission is primarily about tech careers, hiring, interviews, layoffs, compensation, remote work, engineering management, or workplace culture.",
    defaultColor: "GRAY",
    position: 9,
  },
  {
    id: "preset:show-hn-launches",
    slug: "show-hn-launches",
    name: "Show HN & Launches",
    shortLabel: "Show HN",
    promptText:
      "This Hacker News submission is a Show HN project, open-source release announcement, indie maker launch, or personal software/hardware build demonstration.",
    defaultColor: "GREEN",
    position: 10,
  },
  {
    id: "preset:culture-media",
    slug: "culture-media",
    name: "Culture & Media",
    shortLabel: "Culture",
    promptText:
      "This Hacker News submission is primarily about arts, history, books, journalism, gaming, design history, society, or general human-interest essays outside software engineering.",
    defaultColor: "GRAY",
    position: 11,
  },
];

export const StoryMirrorKindSchema = z.enum([
  "gift",
  "archive",
  "wayback",
  "xcancel",
  "fxtwitter",
  "vxtwitter",
  "arxiv_abs",
]);
export type StoryMirrorKind = z.infer<typeof StoryMirrorKindSchema>;

export const StoryMirrorLinkSchema = z.object({
  kind: StoryMirrorKindSchema,
  label: z.string().min(1).max(32),
  url: z.url({ protocol: /^https?$/u }),
  sourceCommentId: z.number().int().positive().nullable().default(null),
});
export type StoryMirrorLink = z.infer<typeof StoryMirrorLinkSchema>;

export const TweetPreviewSchema = z.object({
  authorName: z.string().max(120),
  authorHandle: z.string().max(64),
  text: z.string().max(2000),
  createdAt: z.string().nullable().default(null),
  likes: z.number().int().nonnegative().nullable().default(null),
  reposts: z.number().int().nonnegative().nullable().default(null),
  replies: z.number().int().nonnegative().nullable().default(null),
  hasMedia: z.boolean().default(false),
  mediaAlt: z.string().max(400).nullable().default(null),
  isThread: z.boolean().default(false),
  source: z.enum(["fxtwitter", "vxtwitter", "oembed", "fixture"]),
});
export type TweetPreview = z.infer<typeof TweetPreviewSchema>;

export const StoryCategoryScoreDtoSchema = z.object({
  ruleId: z.string(),
  slug: z.string(),
  name: z.string(),
  shortLabel: z.string(),
  isPreset: z.boolean(),
  probability: z.number().min(0).max(1),
});
export type StoryCategoryScoreDto = z.infer<typeof StoryCategoryScoreDtoSchema>;

export const CategoryRuleDtoSchema = z.object({
  id: z.string(),
  slug: z.string(),
  name: z.string(),
  shortLabel: z.string(),
  promptText: z.string(),
  isPreset: z.boolean(),
  position: z.number().int().nonnegative(),
  action: CategoryActionSchema,
  threshold: CategoryThresholdSchema,
  tagColor: CategoryTagColorSchema,
  recentMatchCount: z.number().int().nonnegative(),
});
export type CategoryRuleDto = z.infer<typeof CategoryRuleDtoSchema>;

export const CategoryFolderDtoSchema = z.object({
  id: z.string(),
  name: z.string(),
  slug: z.string(),
  includeRuleIds: z.array(z.string()),
  excludeRuleIds: z.array(z.string()),
  sortMode: FolderSortModeSchema,
  pinnedInNav: z.boolean(),
  position: z.number().int().nonnegative(),
});
export type CategoryFolderDto = z.infer<typeof CategoryFolderDtoSchema>;

export const SpendStatusDtoSchema = z.object({
  monthKey: z.string(),
  estimatedUsd: z.number().nonnegative(),
  hardCapUsd: z.number().positive(),
  customPaused: z.boolean(),
  allPaused: z.boolean(),
  warningActive: z.boolean(),
});
export type SpendStatusDto = z.infer<typeof SpendStatusDtoSchema>;

export const CategorizationCycleSummarySchema = z.object({
  skippedByFlag: z.boolean(),
  skippedByBudget: z.boolean(),
  customPausedByBudget: z.boolean(),
  scannedStories: z.number().int().nonnegative(),
  enrichedStories: z.number().int().nonnegative(),
  evaluatedStories: z.number().int().nonnegative(),
  scoresWritten: z.number().int().nonnegative(),
  estimatedUsd: z.number().nonnegative(),
});
export type CategorizationCycleSummary = z.infer<
  typeof CategorizationCycleSummarySchema
>;

export const LocalFilterPrefSchema = z.object({
  action: CategoryActionSchema,
  threshold: CategoryThresholdSchema,
  tagColor: CategoryTagColorSchema.optional(),
});
export type LocalFilterPref = z.infer<typeof LocalFilterPrefSchema>;

export const LocalFilterStoreSchema = z.record(
  z.string(),
  LocalFilterPrefSchema,
);
export type LocalFilterStore = z.infer<typeof LocalFilterStoreSchema>;

export function normalizePredicateText(promptText: string): string {
  return promptText.trim().replaceAll(/\s+/gu, " ").toLowerCase();
}

export function slugifyCategoryName(name: string): string {
  const base = name
    .trim()
    .toLowerCase()
    .replaceAll(/[^a-z0-9]+/gu, "-")
    .replaceAll(/^-+|-+$/gu, "")
    .slice(0, 48);
  return base.length > 0 ? base : "category";
}

export function matchesCategoryThreshold(
  probability: number,
  threshold: CategoryThreshold,
): boolean {
  return probability >= THRESHOLD_MIN_PROBABILITY[threshold];
}

export function rewriteXUrl(
  rawUrl: string,
  preference: XMirrorPreference,
): string {
  if (preference === "original") return rawUrl;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (
      host !== "x.com" &&
      host !== "twitter.com" &&
      host !== "mobile.twitter.com"
    ) {
      return rawUrl;
    }
    parsed.hostname =
      preference === "xcancel" ? "xcancel.com" : "fxtwitter.com";
    return parsed.toString();
  } catch {
    return rawUrl;
  }
}

export function isXStatusUrl(rawUrl: string | null | undefined): boolean {
  if (rawUrl === null || rawUrl === undefined) return false;
  try {
    const parsed = new URL(rawUrl);
    const host = parsed.hostname.toLowerCase().replace(/^www\./u, "");
    if (
      host !== "x.com" &&
      host !== "twitter.com" &&
      host !== "mobile.twitter.com"
    ) {
      return false;
    }
    return /^\/[^/]+\/status\/\d+/u.test(parsed.pathname);
  } catch {
    return false;
  }
}

export function shortCategoryLabel(name: string): string {
  const preset = PRESET_CATEGORIES.find(
    (entry) => entry.name.toLowerCase() === name.toLowerCase(),
  );
  if (preset !== undefined) return preset.shortLabel;
  const trimmed = name.trim();
  return trimmed.length <= 16 ? trimmed : `${trimmed.slice(0, 15)}…`;
}
