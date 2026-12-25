import {
  loadStoryTopics,
  withStoryTopics,
} from "@shepherdjerred/orange/server/categorizer/story-topics.ts";
import {
  hydrateChronoStories,
  shouldDimMuted,
} from "@shepherdjerred/orange/server/hydration.ts";
import type { CategoryFolderRecord } from "@shepherdjerred/orange/server/store-category-types.ts";
import type {
  AccountRecord,
  StoryRankRecord,
} from "@shepherdjerred/orange/server/store-types.ts";
import type {
  CategoryFolderDto,
  FolderSortMode,
} from "@shepherdjerred/orange/shared/categories.ts";
import { matchesCategoryThreshold } from "@shepherdjerred/orange/shared/preset-categories.ts";
import type { HnTrpcDeps } from "./context.ts";

const FOLDER_CANDIDATE_LIMIT = 500;
const FOLDER_PAGE_LIMIT = 100;

export function toFolderDto(
  folder: CategoryFolderRecord,
  visibleRuleIds: ReadonlySet<string>,
): CategoryFolderDto {
  return {
    id: folder.id,
    name: folder.name,
    slug: folder.slug,
    // A deleted category can outlive its rule here; drop the dangling id.
    includeRuleIds: folder.includeRuleIds.filter((id) =>
      visibleRuleIds.has(id),
    ),
    excludeRuleIds: folder.excludeRuleIds.filter((id) =>
      visibleRuleIds.has(id),
    ),
    sortMode: folder.sortMode,
    pinnedInNav: folder.pinnedInNav,
    position: folder.position,
  };
}

function byTime(a: StoryRankRecord, b: StoryRankRecord): number {
  return b.storyTime.getTime() - a.storyTime.getTime();
}

function sortFolderStories(
  rows: readonly StoryRankRecord[],
  mode: FolderSortMode,
): StoryRankRecord[] {
  const unranked = Number.MAX_SAFE_INTEGER;
  switch (mode) {
    case "CHRONO": {
      return rows.toSorted(byTime);
    }
    case "NEW": {
      return rows.toSorted(
        (a, b) =>
          b.firstSeenAt.getTime() - a.firstSeenAt.getTime() || byTime(a, b),
      );
    }
    case "TOP": {
      return rows.toSorted(
        (a, b) =>
          (a.currentRank ?? unranked) - (b.currentRank ?? unranked) ||
          b.score - a.score,
      );
    }
  }
}

/** Recent stories in one of the account's folders, or null if it has no such folder. */
export async function loadFolderFeed(
  deps: Pick<HnTrpcDeps, "store" | "behavior">,
  account: AccountRecord,
  slug: string,
) {
  const { store } = deps;
  const [folders, rules, prefs, rows] = await Promise.all([
    store.listCategoryFolders(account.id),
    store.listCategoryRules(account.id),
    store.listAccountCategoryPrefs(account.id),
    store.listTrackedStories(FOLDER_CANDIDATE_LIMIT),
  ]);
  const record = folders.find((folder) => folder.slug === slug);
  if (record === undefined) return null;
  const folder = toFolderDto(record, new Set(rules.map((rule) => rule.id)));
  const topics = await loadStoryTopics(store, {
    accountId: account.id,
    itemIds: rows.map((row) => row.itemId),
    includeScores: await deps.behavior.categorizationEnabled(),
  });
  const thresholds = new Map(
    prefs.map((pref) => [pref.ruleId, pref.threshold]),
  );
  const matching = rows.filter((row) => {
    const matched = new Set(
      (topics.get(row.itemId)?.categoryScores ?? [])
        .filter((score) =>
          matchesCategoryThreshold(
            score.probability,
            thresholds.get(score.ruleId) ?? "BALANCED",
          ),
        )
        .map((score) => score.ruleId),
    );
    return (
      folder.includeRuleIds.some((id) => matched.has(id)) &&
      !folder.excludeRuleIds.some((id) => matched.has(id))
    );
  });
  const page = sortFolderStories(matching, folder.sortMode).slice(
    0,
    FOLDER_PAGE_LIMIT,
  );
  const overlay = await store.getViewerOverlay(
    account.id,
    page.map((row) => row.itemId),
    page.map((row) => row.by),
  );
  return {
    folder,
    items: withStoryTopics(
      hydrateChronoStories(page, overlay, shouldDimMuted(account)),
      topics,
    ),
  };
}
