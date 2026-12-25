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
  sortCategoryRules,
  type AccountCategoryPrefRecord,
  type CategoryFolderRecord,
  type CategoryRuleRecord,
  type CreateCategoryFolderInput,
  type CreateCustomCategoryRuleInput,
  type UpdateCategoryFolderInput,
  type UpdateCustomCategoryRuleInput,
  type UpsertAccountCategoryPrefInput,
} from "./store-category-types.ts";
import type { MemoryStoreState } from "./store-memory-helpers.ts";

export function ensureMemoryPresetCategoryRules(
  state: MemoryStoreState,
): readonly CategoryRuleRecord[] {
  const now = new Date();
  const result: CategoryRuleRecord[] = [];
  for (const preset of PRESET_CATEGORIES) {
    const existing = state.categoryRules.get(preset.id);
    const record: CategoryRuleRecord = {
      id: preset.id,
      accountId: null,
      isPreset: true,
      slug: preset.slug,
      name: preset.name,
      promptText: preset.promptText,
      normalizedHash: computePredicateHash(preset.promptText),
      position: preset.position,
      createdAt: existing?.createdAt ?? now,
      updatedAt: now,
    };
    state.categoryRules.set(record.id, record);
    result.push(record);
  }
  return sortCategoryRules(result);
}

export function listMemoryCategoryRules(
  state: MemoryStoreState,
  accountId: string | null,
): readonly CategoryRuleRecord[] {
  const matched: CategoryRuleRecord[] = [];
  for (const rule of state.categoryRules.values()) {
    if (rule.isPreset || (accountId !== null && rule.accountId === accountId)) {
      matched.push(rule);
    }
  }
  return sortCategoryRules(matched);
}

export function listMemoryAllActiveCategoryRules(
  state: MemoryStoreState,
): readonly CategoryRuleRecord[] {
  return sortCategoryRules([...state.categoryRules.values()]);
}

function accountCustomRules(
  state: MemoryStoreState,
  accountId: string,
): CategoryRuleRecord[] {
  const items: CategoryRuleRecord[] = [];
  for (const rule of state.categoryRules.values()) {
    if (!rule.isPreset && rule.accountId === accountId) {
      items.push(rule);
    }
  }
  return items;
}

export function createMemoryCustomCategoryRule(
  state: MemoryStoreState,
  accountId: string,
  input: CreateCustomCategoryRuleInput,
): CategoryRuleRecord {
  const name = normalizeCustomRuleName(input.name);
  const promptText = normalizeCustomRulePrompt(input.promptText);
  const existing = accountCustomRules(state, accountId);
  if (existing.length >= MAX_CUSTOM_CATEGORIES_PER_ACCOUNT) {
    throw new CategoryLimitError(
      "custom categories",
      MAX_CUSTOM_CATEGORIES_PER_ACCOUNT,
    );
  }
  const takenSlugs = new Set(existing.map((rule) => rule.slug));
  const nextPosition =
    existing.reduce((max, rule) => Math.max(max, rule.position), -1) + 1;
  const now = new Date();
  const record: CategoryRuleRecord = {
    id: crypto.randomUUID(),
    accountId,
    isPreset: false,
    slug: pickUniqueSlug(name, takenSlugs),
    name,
    promptText,
    normalizedHash: computePredicateHash(promptText),
    position: nextPosition,
    createdAt: now,
    updatedAt: now,
  };
  state.categoryRules.set(record.id, record);
  return record;
}

export function updateMemoryCustomCategoryRule(
  state: MemoryStoreState,
  accountId: string,
  ruleId: string,
  input: UpdateCustomCategoryRuleInput,
): CategoryRuleRecord | null {
  const existing = state.categoryRules.get(ruleId);
  if (
    existing === undefined ||
    existing.isPreset ||
    existing.accountId !== accountId
  ) {
    return null;
  }
  const nextName =
    input.name === undefined
      ? existing.name
      : normalizeCustomRuleName(input.name);
  const nextPrompt =
    input.promptText === undefined
      ? existing.promptText
      : normalizeCustomRulePrompt(input.promptText);
  let nextSlug = existing.slug;
  if (nextName !== existing.name) {
    const takenSlugs = new Set(
      accountCustomRules(state, accountId)
        .filter((rule) => rule.id !== ruleId)
        .map((rule) => rule.slug),
    );
    nextSlug = pickUniqueSlug(nextName, takenSlugs);
  }
  const updated: CategoryRuleRecord = {
    ...existing,
    name: nextName,
    slug: nextSlug,
    promptText: nextPrompt,
    normalizedHash: computePredicateHash(nextPrompt),
    updatedAt: new Date(),
  };
  state.categoryRules.set(ruleId, updated);
  return updated;
}

export function deleteMemoryCustomCategoryRule(
  state: MemoryStoreState,
  accountId: string,
  ruleId: string,
): boolean {
  const existing = state.categoryRules.get(ruleId);
  if (
    existing === undefined ||
    existing.isPreset ||
    existing.accountId !== accountId
  ) {
    return false;
  }
  state.categoryRules.delete(ruleId);
  for (const [key, pref] of state.categoryPrefs.entries()) {
    if (pref.ruleId === ruleId) {
      state.categoryPrefs.delete(key);
    }
  }
  return true;
}

export function listMemoryAccountCategoryPrefs(
  state: MemoryStoreState,
  accountId: string,
): readonly AccountCategoryPrefRecord[] {
  const prefs: AccountCategoryPrefRecord[] = [];
  for (const pref of state.categoryPrefs.values()) {
    if (pref.accountId === accountId) prefs.push(pref);
  }
  prefs.sort((a, b) => a.ruleId.localeCompare(b.ruleId));
  return prefs;
}

export function upsertMemoryAccountCategoryPref(
  state: MemoryStoreState,
  accountId: string,
  input: UpsertAccountCategoryPrefInput,
): AccountCategoryPrefRecord {
  const key = `${accountId}:${input.ruleId}`;
  const existing = state.categoryPrefs.get(key);
  const record: AccountCategoryPrefRecord = {
    accountId,
    ruleId: input.ruleId,
    action: input.action,
    threshold: input.threshold,
    tagColor: input.tagColor ?? existing?.tagColor ?? "GRAY",
    updatedAt: new Date(),
  };
  state.categoryPrefs.set(key, record);
  return record;
}

function accountFolders(
  state: MemoryStoreState,
  accountId: string,
): CategoryFolderRecord[] {
  const folders: CategoryFolderRecord[] = [];
  for (const folder of state.categoryFolders.values()) {
    if (folder.accountId === accountId) folders.push(folder);
  }
  return folders;
}

export function listMemoryCategoryFolders(
  state: MemoryStoreState,
  accountId: string,
): readonly CategoryFolderRecord[] {
  const folders = accountFolders(state, accountId);
  folders.sort(
    (a, b) =>
      a.position - b.position || a.createdAt.getTime() - b.createdAt.getTime(),
  );
  return folders;
}

export function createMemoryCategoryFolder(
  state: MemoryStoreState,
  accountId: string,
  input: CreateCategoryFolderInput,
): CategoryFolderRecord {
  const name = normalizeFolderName(input.name);
  const existing = accountFolders(state, accountId);
  if (existing.length >= MAX_CUSTOM_FOLDERS_PER_ACCOUNT) {
    throw new CategoryLimitError("folders", MAX_CUSTOM_FOLDERS_PER_ACCOUNT);
  }
  const takenSlugs = new Set(existing.map((folder) => folder.slug));
  const nextPosition =
    existing.reduce((max, folder) => Math.max(max, folder.position), -1) + 1;
  const now = new Date();
  const record: CategoryFolderRecord = {
    id: crypto.randomUUID(),
    accountId,
    name,
    slug: pickUniqueSlug(name, takenSlugs),
    includeRuleIds: dedupeOrderedStrings(input.includeRuleIds),
    excludeRuleIds: dedupeOrderedStrings(input.excludeRuleIds),
    sortMode: input.sortMode,
    pinnedInNav: input.pinnedInNav,
    position: nextPosition,
    createdAt: now,
    updatedAt: now,
  };
  state.categoryFolders.set(record.id, record);
  return record;
}

export function updateMemoryCategoryFolder(
  state: MemoryStoreState,
  accountId: string,
  folderId: string,
  input: UpdateCategoryFolderInput,
): CategoryFolderRecord | null {
  const existing = state.categoryFolders.get(folderId);
  if (existing === undefined || existing.accountId !== accountId) {
    return null;
  }
  const nextName =
    input.name === undefined ? existing.name : normalizeFolderName(input.name);
  let nextSlug = existing.slug;
  if (nextName !== existing.name) {
    const takenSlugs = new Set(
      accountFolders(state, accountId)
        .filter((folder) => folder.id !== folderId)
        .map((folder) => folder.slug),
    );
    nextSlug = pickUniqueSlug(nextName, takenSlugs);
  }
  const updated: CategoryFolderRecord = {
    ...existing,
    name: nextName,
    slug: nextSlug,
    includeRuleIds:
      input.includeRuleIds === undefined
        ? existing.includeRuleIds
        : dedupeOrderedStrings(input.includeRuleIds),
    excludeRuleIds:
      input.excludeRuleIds === undefined
        ? existing.excludeRuleIds
        : dedupeOrderedStrings(input.excludeRuleIds),
    sortMode: input.sortMode ?? existing.sortMode,
    pinnedInNav: input.pinnedInNav ?? existing.pinnedInNav,
    position: input.position ?? existing.position,
    updatedAt: new Date(),
  };
  state.categoryFolders.set(folderId, updated);
  return updated;
}

export function deleteMemoryCategoryFolder(
  state: MemoryStoreState,
  accountId: string,
  folderId: string,
): boolean {
  const existing = state.categoryFolders.get(folderId);
  if (existing === undefined || existing.accountId !== accountId) {
    return false;
  }
  state.categoryFolders.delete(folderId);
  return true;
}
