import { z } from "zod";
import {
  MAX_CUSTOM_CATEGORY_PROMPT_CHARS,
  slugifyCategoryName,
  type CategoryAction,
  type CategoryThreshold,
  type FolderSortMode,
  type StoryMirrorLink,
  type TweetPreview,
} from "@shepherdjerred/orange/shared/categories.ts";
import type { NoteColor } from "@shepherdjerred/orange/shared/types.ts";

export const ContentResolutionSourceSchema = z.enum([
  "direct",
  "gift_link",
  "wayback",
  "fxtwitter",
  "vxtwitter",
  "x_oembed",
  "arxiv",
  "github",
  "youtube",
  "wikipedia",
  "reddit",
  "hn_only",
  "fixture",
]);
export type ContentResolutionSource = z.infer<
  typeof ContentResolutionSourceSchema
>;

export type StoryEnrichmentRecord = {
  readonly hnItemId: number;
  readonly url: string | null;
  readonly canonicalUrl: string | null;
  readonly domain: string | null;
  readonly contentSource: ContentResolutionSource;
  readonly extractedTitle: string | null;
  readonly excerpt: string;
  readonly contentHash: string;
  readonly mirrors: readonly StoryMirrorLink[];
  readonly tweetPreview: TweetPreview | null;
  readonly enrichedAt: Date;
  readonly categorizedAt: Date | null;
  readonly commentScanCount: number;
};

export type UpsertStoryEnrichmentInput = {
  readonly hnItemId: number;
  readonly url: string | null;
  readonly canonicalUrl: string | null;
  readonly domain: string | null;
  readonly contentSource: ContentResolutionSource;
  readonly extractedTitle: string | null;
  /** For scoring only (at most 6,000 characters); never sent to clients. */
  readonly excerpt: string;
  readonly contentHash: string;
  readonly mirrors: readonly StoryMirrorLink[];
  readonly tweetPreview: TweetPreview | null;
  readonly commentScanCount: number;
};

export type CategoryRuleRecord = {
  readonly id: string;
  readonly accountId: string | null;
  readonly isPreset: boolean;
  readonly slug: string;
  readonly name: string;
  readonly promptText: string;
  readonly normalizedHash: string;
  readonly position: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CreateCustomCategoryRuleInput = {
  readonly name: string;
  readonly promptText: string;
};

export type UpdateCustomCategoryRuleInput = {
  readonly name?: string | undefined;
  readonly promptText?: string | undefined;
};

export type AccountCategoryPrefRecord = {
  readonly accountId: string;
  readonly ruleId: string;
  readonly action: CategoryAction;
  readonly threshold: CategoryThreshold;
  readonly tagColor: NoteColor;
  readonly updatedAt: Date;
};

export type UpsertAccountCategoryPrefInput = {
  readonly ruleId: string;
  readonly action: CategoryAction;
  readonly threshold: CategoryThreshold;
  readonly tagColor?: NoteColor | undefined;
};

export type CategoryFolderRecord = {
  readonly id: string;
  readonly accountId: string;
  readonly name: string;
  readonly slug: string;
  readonly includeRuleIds: readonly string[];
  readonly excludeRuleIds: readonly string[];
  readonly sortMode: FolderSortMode;
  readonly pinnedInNav: boolean;
  readonly position: number;
  readonly createdAt: Date;
  readonly updatedAt: Date;
};

export type CreateCategoryFolderInput = {
  readonly name: string;
  readonly includeRuleIds: readonly string[];
  readonly excludeRuleIds: readonly string[];
  readonly sortMode: FolderSortMode;
  readonly pinnedInNav: boolean;
};

export type UpdateCategoryFolderInput = {
  readonly name?: string | undefined;
  readonly includeRuleIds?: readonly string[] | undefined;
  readonly excludeRuleIds?: readonly string[] | undefined;
  readonly sortMode?: FolderSortMode | undefined;
  readonly pinnedInNav?: boolean | undefined;
  readonly position?: number | undefined;
};

export type StoryCategoryScoreRecord = {
  readonly hnItemId: number;
  readonly predicateHash: string;
  readonly probability: number;
  readonly model: string;
  readonly evaluatedAt: Date;
};

export type UpsertStoryCategoryScoreInput = {
  readonly hnItemId: number;
  readonly predicateHash: string;
  readonly probability: number;
  readonly model: string;
  readonly evaluatedAt?: Date | undefined;
};

export type LlmSpendLedgerInput = {
  readonly monthKey: string;
  readonly workload: string;
  readonly storyCount: number;
  readonly predicateCount: number;
  readonly inputTokens: number;
  readonly cachedInputTokens: number;
  readonly cacheWriteTokens: number;
  readonly estimatedUsd: number;
};

export type HnCategoryStore = {
  readonly ensurePresetCategoryRules: () => Promise<
    readonly CategoryRuleRecord[]
  >;
  readonly listCategoryRules: (
    accountId: string | null,
  ) => Promise<readonly CategoryRuleRecord[]>;
  readonly listAllActiveCategoryRules: () => Promise<
    readonly CategoryRuleRecord[]
  >;
  readonly createCustomCategoryRule: (
    accountId: string,
    input: CreateCustomCategoryRuleInput,
  ) => Promise<CategoryRuleRecord>;
  readonly updateCustomCategoryRule: (
    accountId: string,
    ruleId: string,
    input: UpdateCustomCategoryRuleInput,
  ) => Promise<CategoryRuleRecord | null>;
  readonly deleteCustomCategoryRule: (
    accountId: string,
    ruleId: string,
  ) => Promise<boolean>;

  readonly listAccountCategoryPrefs: (
    accountId: string,
  ) => Promise<readonly AccountCategoryPrefRecord[]>;
  readonly upsertAccountCategoryPref: (
    accountId: string,
    input: UpsertAccountCategoryPrefInput,
  ) => Promise<AccountCategoryPrefRecord>;

  readonly listCategoryFolders: (
    accountId: string,
  ) => Promise<readonly CategoryFolderRecord[]>;
  readonly createCategoryFolder: (
    accountId: string,
    input: CreateCategoryFolderInput,
  ) => Promise<CategoryFolderRecord>;
  readonly updateCategoryFolder: (
    accountId: string,
    folderId: string,
    input: UpdateCategoryFolderInput,
  ) => Promise<CategoryFolderRecord | null>;
  readonly deleteCategoryFolder: (
    accountId: string,
    folderId: string,
  ) => Promise<boolean>;

  readonly getStoryEnrichmentsByIds: (
    itemIds: readonly number[],
  ) => Promise<ReadonlyMap<number, StoryEnrichmentRecord>>;
  readonly upsertStoryEnrichment: (
    input: UpsertStoryEnrichmentInput,
  ) => Promise<StoryEnrichmentRecord>;
  readonly markStoryCategorized: (hnItemId: number, at: Date) => Promise<void>;

  readonly getStoryCategoryScoresByIds: (
    itemIds: readonly number[],
    predicateHashes?: readonly string[],
  ) => Promise<ReadonlyMap<number, readonly StoryCategoryScoreRecord[]>>;
  readonly upsertStoryCategoryScores: (
    scores: readonly UpsertStoryCategoryScoreInput[],
  ) => Promise<number>;
  readonly countRecentScoreMatchesByHash: (
    predicateHashes: readonly string[],
    since: Date,
    minProbability?: number,
  ) => Promise<ReadonlyMap<string, number>>;
  readonly getRecentEnrichedItemIds: (
    since: Date,
    limit: number,
  ) => Promise<readonly number[]>;

  readonly recordLlmSpend: (input: LlmSpendLedgerInput) => Promise<void>;
  readonly getMonthlyLlmSpendUsd: (monthKey: string) => Promise<number>;
};

/** An account already has as many categories or folders as it may keep. */
export class CategoryLimitError extends Error {
  constructor(kind: "custom categories" | "folders", limit: number) {
    super(`You can keep at most ${String(limit)} ${kind}`);
    this.name = "CategoryLimitError";
  }
}

export function normalizeCustomRuleName(rawName: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw new Error("Category name must not be empty");
  }
  return trimmed;
}

export function normalizeCustomRulePrompt(rawPrompt: string): string {
  const trimmed = rawPrompt.trim();
  if (trimmed.length === 0) {
    throw new Error("Category prompt must not be empty");
  }
  if (trimmed.length > MAX_CUSTOM_CATEGORY_PROMPT_CHARS) {
    throw new Error(
      `Category prompt must be at most ${String(MAX_CUSTOM_CATEGORY_PROMPT_CHARS)} characters`,
    );
  }
  return trimmed;
}

export function normalizeFolderName(rawName: string): string {
  const trimmed = rawName.trim();
  if (trimmed.length === 0) {
    throw new Error("Folder name must not be empty");
  }
  return trimmed;
}

export function pickUniqueSlug(
  name: string,
  takenSlugs: ReadonlySet<string>,
): string {
  const base = slugifyCategoryName(name);
  if (!takenSlugs.has(base)) return base;
  let suffix = 2;
  while (takenSlugs.has(`${base}-${String(suffix)}`)) {
    suffix += 1;
  }
  return `${base}-${String(suffix)}`;
}

export function dedupeOrderedStrings(
  values: readonly string[],
): readonly string[] {
  const seen = new Set<string>();
  const result: string[] = [];
  for (const value of values) {
    if (!seen.has(value)) {
      seen.add(value);
      result.push(value);
    }
  }
  return result;
}

export function dedupeScoreInputs(
  scores: readonly UpsertStoryCategoryScoreInput[],
  fallbackAt: Date,
): readonly StoryCategoryScoreRecord[] {
  const byKey = new Map<string, StoryCategoryScoreRecord>();
  for (const score of scores) {
    const key = `${String(score.hnItemId)}:${score.predicateHash}`;
    byKey.set(key, {
      hnItemId: score.hnItemId,
      predicateHash: score.predicateHash,
      probability: score.probability,
      model: score.model,
      evaluatedAt: score.evaluatedAt ?? fallbackAt,
    });
  }
  return [...byKey.values()];
}

export function sortCategoryRules(
  rules: CategoryRuleRecord[],
): CategoryRuleRecord[] {
  rules.sort(
    (a, b) =>
      Number(b.isPreset) - Number(a.isPreset) ||
      a.position - b.position ||
      a.createdAt.getTime() - b.createdAt.getTime(),
  );
  return rules;
}
