import { z } from "zod";
import {
  CATEGORY_ACTIONS,
  CATEGORY_TAG_COLORS,
  CATEGORY_THRESHOLDS,
} from "./choices.ts";
import { PRESET_CATEGORIES } from "./preset-categories.ts";

export const CategoryTagColorSchema = z.enum(CATEGORY_TAG_COLORS);
export type CategoryTagColor = z.infer<typeof CategoryTagColorSchema>;

export const CategoryActionSchema = z.enum(CATEGORY_ACTIONS);
export type CategoryAction = z.infer<typeof CategoryActionSchema>;

export const CategoryThresholdSchema = z.enum(CATEGORY_THRESHOLDS);
export type CategoryThreshold = z.infer<typeof CategoryThresholdSchema>;

export const FolderSortModeSchema = z.enum(["TOP", "CHRONO", "NEW"]);
export type FolderSortMode = z.infer<typeof FolderSortModeSchema>;

export const XMirrorPreferenceSchema = z.enum([
  "original",
  "xcancel",
  "fxtwitter",
  "vxtwitter",
]);
export type XMirrorPreference = z.infer<typeof XMirrorPreferenceSchema>;

export const MAX_CUSTOM_CATEGORIES_PER_ACCOUNT = 10;
export const MAX_CUSTOM_CATEGORY_PROMPT_CHARS = 240;
export const MAX_CUSTOM_FOLDERS_PER_ACCOUNT = 5;
export const MAX_BACKFILLS_PER_HOUR = 3;

export const BUDGET_WARN_USD = 16;
export const BUDGET_PAUSE_CUSTOM_USD = 18;
export const BUDGET_PAUSE_ALL_USD = 19.5;
export const BUDGET_HARD_CAP_USD = 20;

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
  skippedByBackoff: z.boolean().default(false),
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

export type LocalFilterPref = {
  readonly action: CategoryAction;
  readonly threshold: CategoryThreshold;
  readonly tagColor?: CategoryTagColor | undefined;
};

export type LocalFilterStore = Readonly<Record<string, LocalFilterPref>>;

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

export function shortCategoryLabel(name: string): string {
  const preset = PRESET_CATEGORIES.find(
    (entry) => entry.name.toLowerCase() === name.toLowerCase(),
  );
  if (preset !== undefined) return preset.shortLabel;
  const trimmed = name.trim();
  return trimmed.length <= 16 ? trimmed : `${trimmed.slice(0, 15)}…`;
}
