import type {
  Prisma,
  AccountCategoryPref as PrismaAccountCategoryPref,
  CategoryFolder as PrismaCategoryFolder,
  CategoryRule as PrismaCategoryRule,
  PrismaClient,
} from "#generated/prisma/client.ts";
import { computePredicateHash } from "@shepherdjerred/orange/server/categorizer/predicate-hash.ts";
import {
  MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
  MAX_CUSTOM_FOLDERS_PER_ACCOUNT,
} from "@shepherdjerred/orange/shared/categories.ts";
import { PRESET_CATEGORIES } from "@shepherdjerred/orange/shared/preset-categories.ts";
import {
  CategoryLimitError,
  dedupeOrderedStrings,
  normalizeCustomRuleName,
  normalizeCustomRulePrompt,
  normalizeFolderName,
  pickUniqueSlug,
  type AccountCategoryPrefRecord,
  type CategoryFolderRecord,
  type CategoryRuleRecord,
  type CreateCategoryFolderInput,
  type CreateCustomCategoryRuleInput,
  type UpdateCategoryFolderInput,
  type UpdateCustomCategoryRuleInput,
  type UpsertAccountCategoryPrefInput,
} from "./store-category-types.ts";

function toRuleRecord(row: PrismaCategoryRule): CategoryRuleRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    isPreset: row.isPreset,
    slug: row.slug,
    name: row.name,
    promptText: row.promptText,
    normalizedHash: row.normalizedHash,
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

function toPrefRecord(
  row: PrismaAccountCategoryPref,
): AccountCategoryPrefRecord {
  return {
    accountId: row.accountId,
    ruleId: row.ruleId,
    action: row.action,
    threshold: row.threshold,
    tagColor: row.tagColor,
    updatedAt: row.updatedAt,
  };
}

function toFolderRecord(row: PrismaCategoryFolder): CategoryFolderRecord {
  return {
    id: row.id,
    accountId: row.accountId,
    name: row.name,
    slug: row.slug,
    includeRuleIds: row.includeRuleIds,
    excludeRuleIds: row.excludeRuleIds,
    sortMode: row.sortMode,
    pinnedInNav: row.pinnedInNav,
    position: row.position,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** Makes one account's changes take turns, so limits and slugs stay correct. */
async function lockAccount(
  tx: Prisma.TransactionClient,
  accountId: string,
): Promise<void> {
  await tx.$queryRaw`SELECT 1 FROM "hn_accounts" WHERE "id" = ${accountId} FOR UPDATE`;
}

export async function ensurePrismaPresetCategoryRules(
  prisma: PrismaClient,
): Promise<readonly CategoryRuleRecord[]> {
  return prisma.$transaction(async (tx) => {
    const records: CategoryRuleRecord[] = [];
    for (const preset of PRESET_CATEGORIES) {
      const normalizedHash = computePredicateHash(preset.promptText);
      const row = await tx.categoryRule.upsert({
        where: { id: preset.id },
        create: {
          id: preset.id,
          accountId: null,
          isPreset: true,
          slug: preset.slug,
          name: preset.name,
          promptText: preset.promptText,
          normalizedHash,
          position: preset.position,
        },
        update: {
          accountId: null,
          isPreset: true,
          slug: preset.slug,
          name: preset.name,
          promptText: preset.promptText,
          normalizedHash,
          position: preset.position,
        },
      });
      records.push(toRuleRecord(row));
    }
    return records;
  });
}

export async function listPrismaCategoryRules(
  prisma: PrismaClient,
  accountId: string | null,
): Promise<readonly CategoryRuleRecord[]> {
  const rows = await prisma.categoryRule.findMany({
    where:
      accountId === null
        ? { isPreset: true }
        : { OR: [{ isPreset: true }, { accountId }] },
    orderBy: [{ isPreset: "desc" }, { position: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => toRuleRecord(row));
}

export async function listPrismaAllActiveCategoryRules(
  prisma: PrismaClient,
): Promise<readonly CategoryRuleRecord[]> {
  const rows = await prisma.categoryRule.findMany({
    orderBy: [{ isPreset: "desc" }, { position: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => toRuleRecord(row));
}

export async function createPrismaCustomCategoryRule(
  prisma: PrismaClient,
  accountId: string,
  input: CreateCustomCategoryRuleInput,
): Promise<CategoryRuleRecord> {
  const name = normalizeCustomRuleName(input.name);
  const promptText = normalizeCustomRulePrompt(input.promptText);
  const normalizedHash = computePredicateHash(promptText);
  return prisma.$transaction(async (tx) => {
    await lockAccount(tx, accountId);
    const existing = await tx.categoryRule.findMany({
      where: { accountId, isPreset: false },
      select: { slug: true, position: true },
    });
    if (existing.length >= MAX_CUSTOM_CATEGORIES_PER_ACCOUNT) {
      throw new CategoryLimitError(
        "custom categories",
        MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
      );
    }
    const takenSlugs = new Set(existing.map((row) => row.slug));
    const nextPosition =
      existing.reduce((max, row) => Math.max(max, row.position), -1) + 1;
    const row = await tx.categoryRule.create({
      data: {
        accountId,
        isPreset: false,
        slug: pickUniqueSlug(name, takenSlugs),
        name,
        promptText,
        normalizedHash,
        position: nextPosition,
      },
    });
    return toRuleRecord(row);
  });
}

export async function updatePrismaCustomCategoryRule(
  prisma: PrismaClient,
  accountId: string,
  ruleId: string,
  input: UpdateCustomCategoryRuleInput,
): Promise<CategoryRuleRecord | null> {
  const nextName =
    input.name === undefined ? undefined : normalizeCustomRuleName(input.name);
  const nextPrompt =
    input.promptText === undefined
      ? undefined
      : normalizeCustomRulePrompt(input.promptText);

  return prisma.$transaction(async (tx) => {
    await lockAccount(tx, accountId);
    const existing = await tx.categoryRule.findFirst({
      where: { id: ruleId, accountId, isPreset: false },
    });
    if (existing === null) return null;

    let nextSlug = existing.slug;
    if (nextName !== undefined && nextName !== existing.name) {
      const siblings = await tx.categoryRule.findMany({
        where: { accountId, id: { not: ruleId } },
        select: { slug: true },
      });
      const taken = new Set(siblings.map((row) => row.slug));
      nextSlug = pickUniqueSlug(nextName, taken);
    }

    const row = await tx.categoryRule.update({
      where: { id: ruleId },
      data: {
        ...(nextName === undefined ? {} : { name: nextName, slug: nextSlug }),
        ...(nextPrompt === undefined
          ? {}
          : {
              promptText: nextPrompt,
              normalizedHash: computePredicateHash(nextPrompt),
            }),
      },
    });
    return toRuleRecord(row);
  });
}

export async function deletePrismaCustomCategoryRule(
  prisma: PrismaClient,
  accountId: string,
  ruleId: string,
): Promise<boolean> {
  const result = await prisma.categoryRule.deleteMany({
    where: { id: ruleId, accountId, isPreset: false },
  });
  return result.count > 0;
}

export async function listPrismaAccountCategoryPrefs(
  prisma: PrismaClient,
  accountId: string,
): Promise<readonly AccountCategoryPrefRecord[]> {
  const rows = await prisma.accountCategoryPref.findMany({
    where: { accountId },
    orderBy: { ruleId: "asc" },
  });
  return rows.map((row) => toPrefRecord(row));
}

export async function upsertPrismaAccountCategoryPref(
  prisma: PrismaClient,
  accountId: string,
  input: UpsertAccountCategoryPrefInput,
): Promise<AccountCategoryPrefRecord> {
  const row = await prisma.accountCategoryPref.upsert({
    where: { accountId_ruleId: { accountId, ruleId: input.ruleId } },
    create: {
      accountId,
      ruleId: input.ruleId,
      action: input.action,
      threshold: input.threshold,
      tagColor: input.tagColor ?? "GRAY",
    },
    update: {
      action: input.action,
      threshold: input.threshold,
      ...(input.tagColor === undefined ? {} : { tagColor: input.tagColor }),
    },
  });
  return toPrefRecord(row);
}

export async function listPrismaCategoryFolders(
  prisma: PrismaClient,
  accountId: string,
): Promise<readonly CategoryFolderRecord[]> {
  const rows = await prisma.categoryFolder.findMany({
    where: { accountId },
    orderBy: [{ position: "asc" }, { createdAt: "asc" }],
  });
  return rows.map((row) => toFolderRecord(row));
}

export async function createPrismaCategoryFolder(
  prisma: PrismaClient,
  accountId: string,
  input: CreateCategoryFolderInput,
): Promise<CategoryFolderRecord> {
  const name = normalizeFolderName(input.name);
  return prisma.$transaction(async (tx) => {
    await lockAccount(tx, accountId);
    const existing = await tx.categoryFolder.findMany({
      where: { accountId },
      select: { slug: true, position: true },
    });
    if (existing.length >= MAX_CUSTOM_FOLDERS_PER_ACCOUNT) {
      throw new CategoryLimitError("folders", MAX_CUSTOM_FOLDERS_PER_ACCOUNT);
    }
    const taken = new Set(existing.map((row) => row.slug));
    const nextPosition =
      existing.reduce((max, row) => Math.max(max, row.position), -1) + 1;
    const row = await tx.categoryFolder.create({
      data: {
        accountId,
        name,
        slug: pickUniqueSlug(name, taken),
        includeRuleIds: [...dedupeOrderedStrings(input.includeRuleIds)],
        excludeRuleIds: [...dedupeOrderedStrings(input.excludeRuleIds)],
        sortMode: input.sortMode,
        pinnedInNav: input.pinnedInNav,
        position: nextPosition,
      },
    });
    return toFolderRecord(row);
  });
}

export async function updatePrismaCategoryFolder(
  prisma: PrismaClient,
  accountId: string,
  folderId: string,
  input: UpdateCategoryFolderInput,
): Promise<CategoryFolderRecord | null> {
  const nextName =
    input.name === undefined ? undefined : normalizeFolderName(input.name);
  return prisma.$transaction(async (tx) => {
    await lockAccount(tx, accountId);
    const existing = await tx.categoryFolder.findFirst({
      where: { id: folderId, accountId },
    });
    if (existing === null) return null;

    let nextSlug = existing.slug;
    if (nextName !== undefined && nextName !== existing.name) {
      const siblings = await tx.categoryFolder.findMany({
        where: { accountId, id: { not: folderId } },
        select: { slug: true },
      });
      nextSlug = pickUniqueSlug(
        nextName,
        new Set(siblings.map((row) => row.slug)),
      );
    }

    const row = await tx.categoryFolder.update({
      where: { id: folderId },
      data: {
        ...(nextName === undefined ? {} : { name: nextName, slug: nextSlug }),
        ...(input.includeRuleIds === undefined
          ? {}
          : {
              includeRuleIds: [...dedupeOrderedStrings(input.includeRuleIds)],
            }),
        ...(input.excludeRuleIds === undefined
          ? {}
          : {
              excludeRuleIds: [...dedupeOrderedStrings(input.excludeRuleIds)],
            }),
        ...(input.sortMode === undefined ? {} : { sortMode: input.sortMode }),
        ...(input.pinnedInNav === undefined
          ? {}
          : { pinnedInNav: input.pinnedInNav }),
        ...(input.position === undefined ? {} : { position: input.position }),
      },
    });
    return toFolderRecord(row);
  });
}

export async function deletePrismaCategoryFolder(
  prisma: PrismaClient,
  accountId: string,
  folderId: string,
): Promise<boolean> {
  const result = await prisma.categoryFolder.deleteMany({
    where: { id: folderId, accountId },
  });
  return result.count > 0;
}
