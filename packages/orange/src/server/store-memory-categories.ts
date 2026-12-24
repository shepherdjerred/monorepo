import {
  countMemoryRecentScoreMatchesByHash,
  getMemoryMonthlyLlmSpendUsd,
  getMemoryRecentEnrichedItemIds,
  getMemoryStoryCategoryScoresByIds,
  getMemoryStoryEnrichmentsByIds,
  markMemoryStoryCategorized,
  recordMemoryLlmSpend,
  upsertMemoryStoryCategoryScores,
  upsertMemoryStoryEnrichment,
} from "./store-memory-categories-data.ts";
import {
  createMemoryCategoryFolder,
  createMemoryCustomCategoryRule,
  deleteMemoryCategoryFolder,
  deleteMemoryCustomCategoryRule,
  ensureMemoryPresetCategoryRules,
  listMemoryAccountCategoryPrefs,
  listMemoryAllActiveCategoryRules,
  listMemoryCategoryFolders,
  listMemoryCategoryRules,
  updateMemoryCategoryFolder,
  updateMemoryCustomCategoryRule,
  upsertMemoryAccountCategoryPref,
} from "./store-memory-categories-rules.ts";
import {
  createMemoryStoreState,
  type MemoryStoreState,
} from "./store-memory-helpers.ts";
import type {
  AccountCategoryPrefRecord,
  CategoryFolderRecord,
  CategoryRuleRecord,
  CreateCategoryFolderInput,
  CreateCustomCategoryRuleInput,
  HnCategoryStore,
  LlmSpendLedgerInput,
  StoryCategoryScoreRecord,
  StoryEnrichmentRecord,
  UpdateCategoryFolderInput,
  UpdateCustomCategoryRuleInput,
  UpsertAccountCategoryPrefInput,
  UpsertStoryCategoryScoreInput,
  UpsertStoryEnrichmentInput,
} from "./store-category-types.ts";

function toRejectedError(error: unknown): Promise<never> {
  return Promise.reject(
    error instanceof Error ? error : new Error(String(error)),
  );
}

export class MemoryCategoryStore implements HnCategoryStore {
  protected readonly state: MemoryStoreState = createMemoryStoreState();

  ensurePresetCategoryRules(): Promise<readonly CategoryRuleRecord[]> {
    return Promise.resolve(ensureMemoryPresetCategoryRules(this.state));
  }

  listCategoryRules(
    accountId: string | null,
  ): Promise<readonly CategoryRuleRecord[]> {
    return Promise.resolve(listMemoryCategoryRules(this.state, accountId));
  }

  listAllActiveCategoryRules(): Promise<readonly CategoryRuleRecord[]> {
    return Promise.resolve(listMemoryAllActiveCategoryRules(this.state));
  }

  createCustomCategoryRule(
    accountId: string,
    input: CreateCustomCategoryRuleInput,
  ): Promise<CategoryRuleRecord> {
    try {
      return Promise.resolve(
        createMemoryCustomCategoryRule(this.state, accountId, input),
      );
    } catch (error) {
      return toRejectedError(error);
    }
  }

  updateCustomCategoryRule(
    accountId: string,
    ruleId: string,
    input: UpdateCustomCategoryRuleInput,
  ): Promise<CategoryRuleRecord | null> {
    try {
      return Promise.resolve(
        updateMemoryCustomCategoryRule(this.state, accountId, ruleId, input),
      );
    } catch (error) {
      return toRejectedError(error);
    }
  }

  deleteCustomCategoryRule(
    accountId: string,
    ruleId: string,
  ): Promise<boolean> {
    return Promise.resolve(
      deleteMemoryCustomCategoryRule(this.state, accountId, ruleId),
    );
  }

  listAccountCategoryPrefs(
    accountId: string,
  ): Promise<readonly AccountCategoryPrefRecord[]> {
    return Promise.resolve(
      listMemoryAccountCategoryPrefs(this.state, accountId),
    );
  }

  upsertAccountCategoryPref(
    accountId: string,
    input: UpsertAccountCategoryPrefInput,
  ): Promise<AccountCategoryPrefRecord> {
    return Promise.resolve(
      upsertMemoryAccountCategoryPref(this.state, accountId, input),
    );
  }

  listCategoryFolders(
    accountId: string,
  ): Promise<readonly CategoryFolderRecord[]> {
    return Promise.resolve(listMemoryCategoryFolders(this.state, accountId));
  }

  createCategoryFolder(
    accountId: string,
    input: CreateCategoryFolderInput,
  ): Promise<CategoryFolderRecord> {
    try {
      return Promise.resolve(
        createMemoryCategoryFolder(this.state, accountId, input),
      );
    } catch (error) {
      return toRejectedError(error);
    }
  }

  updateCategoryFolder(
    accountId: string,
    folderId: string,
    input: UpdateCategoryFolderInput,
  ): Promise<CategoryFolderRecord | null> {
    try {
      return Promise.resolve(
        updateMemoryCategoryFolder(this.state, accountId, folderId, input),
      );
    } catch (error) {
      return toRejectedError(error);
    }
  }

  deleteCategoryFolder(accountId: string, folderId: string): Promise<boolean> {
    return Promise.resolve(
      deleteMemoryCategoryFolder(this.state, accountId, folderId),
    );
  }

  getStoryEnrichmentsByIds(
    itemIds: readonly number[],
  ): Promise<ReadonlyMap<number, StoryEnrichmentRecord>> {
    return Promise.resolve(getMemoryStoryEnrichmentsByIds(this.state, itemIds));
  }

  upsertStoryEnrichment(
    input: UpsertStoryEnrichmentInput,
  ): Promise<StoryEnrichmentRecord> {
    return Promise.resolve(upsertMemoryStoryEnrichment(this.state, input));
  }

  markStoryCategorized(hnItemId: number, at: Date): Promise<void> {
    markMemoryStoryCategorized(this.state, hnItemId, at);
    return Promise.resolve();
  }

  getStoryCategoryScoresByIds(
    itemIds: readonly number[],
    predicateHashes?: readonly string[],
  ): Promise<ReadonlyMap<number, readonly StoryCategoryScoreRecord[]>> {
    return Promise.resolve(
      getMemoryStoryCategoryScoresByIds(this.state, itemIds, predicateHashes),
    );
  }

  upsertStoryCategoryScores(
    scores: readonly UpsertStoryCategoryScoreInput[],
  ): Promise<number> {
    return Promise.resolve(upsertMemoryStoryCategoryScores(this.state, scores));
  }

  countRecentScoreMatchesByHash(
    predicateHashes: readonly string[],
    since: Date,
    minProbability?: number,
  ): Promise<ReadonlyMap<string, number>> {
    return Promise.resolve(
      countMemoryRecentScoreMatchesByHash(
        this.state,
        predicateHashes,
        since,
        minProbability,
      ),
    );
  }

  getRecentEnrichedItemIds(
    since: Date,
    limit: number,
  ): Promise<readonly number[]> {
    return Promise.resolve(
      getMemoryRecentEnrichedItemIds(this.state, since, limit),
    );
  }

  recordLlmSpend(input: LlmSpendLedgerInput): Promise<void> {
    recordMemoryLlmSpend(this.state, input);
    return Promise.resolve();
  }

  getMonthlyLlmSpendUsd(monthKey: string): Promise<number> {
    return Promise.resolve(getMemoryMonthlyLlmSpendUsd(this.state, monthKey));
  }
}
