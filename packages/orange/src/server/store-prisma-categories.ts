import { PrismaClient } from "#generated/prisma/client.ts";
import { createDatabaseAdapter } from "@shepherdjerred/orange/db.ts";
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
import {
  countPrismaRecentScoreMatchesByHash,
  getPrismaMonthlyLlmSpendUsd,
  getPrismaRecentEnrichedItemIds,
  getPrismaStoryCategoryScoresByIds,
  getPrismaStoryEnrichmentsByIds,
  markPrismaStoryCategorized,
  recordPrismaLlmSpend,
  upsertPrismaStoryCategoryScores,
  upsertPrismaStoryEnrichment,
} from "./store-prisma-categories-data.ts";
import {
  createPrismaCategoryFolder,
  createPrismaCustomCategoryRule,
  deletePrismaCategoryFolder,
  deletePrismaCustomCategoryRule,
  ensurePrismaPresetCategoryRules,
  listPrismaAccountCategoryPrefs,
  listPrismaAllActiveCategoryRules,
  listPrismaCategoryFolders,
  listPrismaCategoryRules,
  updatePrismaCategoryFolder,
  updatePrismaCustomCategoryRule,
  upsertPrismaAccountCategoryPref,
} from "./store-prisma-categories-rules.ts";

export class PrismaCategoryStore implements HnCategoryStore {
  protected readonly prisma: PrismaClient;

  constructor(connectionStringOrClient: string | PrismaClient) {
    this.prisma =
      typeof connectionStringOrClient === "string"
        ? new PrismaClient({
            adapter: createDatabaseAdapter(connectionStringOrClient),
          })
        : connectionStringOrClient;
  }

  ensurePresetCategoryRules(): Promise<readonly CategoryRuleRecord[]> {
    return ensurePrismaPresetCategoryRules(this.prisma);
  }

  listCategoryRules(
    accountId: string | null,
  ): Promise<readonly CategoryRuleRecord[]> {
    return listPrismaCategoryRules(this.prisma, accountId);
  }

  listAllActiveCategoryRules(): Promise<readonly CategoryRuleRecord[]> {
    return listPrismaAllActiveCategoryRules(this.prisma);
  }

  createCustomCategoryRule(
    accountId: string,
    input: CreateCustomCategoryRuleInput,
  ): Promise<CategoryRuleRecord> {
    return createPrismaCustomCategoryRule(this.prisma, accountId, input);
  }

  updateCustomCategoryRule(
    accountId: string,
    ruleId: string,
    input: UpdateCustomCategoryRuleInput,
  ): Promise<CategoryRuleRecord | null> {
    return updatePrismaCustomCategoryRule(
      this.prisma,
      accountId,
      ruleId,
      input,
    );
  }

  deleteCustomCategoryRule(
    accountId: string,
    ruleId: string,
  ): Promise<boolean> {
    return deletePrismaCustomCategoryRule(this.prisma, accountId, ruleId);
  }

  listAccountCategoryPrefs(
    accountId: string,
  ): Promise<readonly AccountCategoryPrefRecord[]> {
    return listPrismaAccountCategoryPrefs(this.prisma, accountId);
  }

  upsertAccountCategoryPref(
    accountId: string,
    input: UpsertAccountCategoryPrefInput,
  ): Promise<AccountCategoryPrefRecord> {
    return upsertPrismaAccountCategoryPref(this.prisma, accountId, input);
  }

  listCategoryFolders(
    accountId: string,
  ): Promise<readonly CategoryFolderRecord[]> {
    return listPrismaCategoryFolders(this.prisma, accountId);
  }

  createCategoryFolder(
    accountId: string,
    input: CreateCategoryFolderInput,
  ): Promise<CategoryFolderRecord> {
    return createPrismaCategoryFolder(this.prisma, accountId, input);
  }

  updateCategoryFolder(
    accountId: string,
    folderId: string,
    input: UpdateCategoryFolderInput,
  ): Promise<CategoryFolderRecord | null> {
    return updatePrismaCategoryFolder(this.prisma, accountId, folderId, input);
  }

  deleteCategoryFolder(accountId: string, folderId: string): Promise<boolean> {
    return deletePrismaCategoryFolder(this.prisma, accountId, folderId);
  }

  getStoryEnrichmentsByIds(
    itemIds: readonly number[],
  ): Promise<ReadonlyMap<number, StoryEnrichmentRecord>> {
    return getPrismaStoryEnrichmentsByIds(this.prisma, itemIds);
  }

  upsertStoryEnrichment(
    input: UpsertStoryEnrichmentInput,
  ): Promise<StoryEnrichmentRecord> {
    return upsertPrismaStoryEnrichment(this.prisma, input);
  }

  markStoryCategorized(hnItemId: number, at: Date): Promise<void> {
    return markPrismaStoryCategorized(this.prisma, hnItemId, at);
  }

  getStoryCategoryScoresByIds(
    itemIds: readonly number[],
    predicateHashes?: readonly string[],
  ): Promise<ReadonlyMap<number, readonly StoryCategoryScoreRecord[]>> {
    return getPrismaStoryCategoryScoresByIds(
      this.prisma,
      itemIds,
      predicateHashes,
    );
  }

  upsertStoryCategoryScores(
    scores: readonly UpsertStoryCategoryScoreInput[],
  ): Promise<number> {
    return upsertPrismaStoryCategoryScores(this.prisma, scores);
  }

  countRecentScoreMatchesByHash(
    predicateHashes: readonly string[],
    since: Date,
    minProbability?: number,
  ): Promise<ReadonlyMap<string, number>> {
    return countPrismaRecentScoreMatchesByHash(
      this.prisma,
      predicateHashes,
      since,
      minProbability,
    );
  }

  getRecentEnrichedItemIds(
    since: Date,
    limit: number,
  ): Promise<readonly number[]> {
    return getPrismaRecentEnrichedItemIds(this.prisma, since, limit);
  }

  recordLlmSpend(input: LlmSpendLedgerInput): Promise<void> {
    return recordPrismaLlmSpend(this.prisma, input);
  }

  getMonthlyLlmSpendUsd(monthKey: string): Promise<number> {
    return getPrismaMonthlyLlmSpendUsd(this.prisma, monthKey);
  }
}
