import {
  shortCategoryLabel,
  type StoryCategoryScoreDto,
  type StoryMirrorLink,
  type TweetPreview,
} from "@shepherdjerred/orange/shared/categories.ts";
import { THRESHOLD_MIN_PROBABILITY } from "@shepherdjerred/orange/shared/preset-categories.ts";
import type { HnStore } from "@shepherdjerred/orange/server/store-types.ts";

export type StoryTopics = {
  readonly categoryScores: readonly StoryCategoryScoreDto[];
  readonly mirrors: readonly StoryMirrorLink[];
  readonly tweetPreview: TweetPreview | null;
};

const NO_TOPICS: StoryTopics = {
  categoryScores: [],
  mirrors: [],
  tweetPreview: null,
};

/**
 * Loads the topic scores and reader links the client may see for these
 * stories. The stored article excerpt never leaves the server.
 */
export async function loadStoryTopics(
  store: HnStore,
  input: {
    readonly accountId: string | null;
    readonly itemIds: readonly number[];
    readonly includeScores: boolean;
    /** Feeds drop scores no threshold could match; the item page shows all. */
    readonly minProbability?: number | undefined;
  },
): Promise<ReadonlyMap<number, StoryTopics>> {
  const minProbability =
    input.minProbability ?? THRESHOLD_MIN_PROBABILITY.BROAD;
  const [rules, enrichments] = await Promise.all([
    input.includeScores ? store.listCategoryRules(input.accountId) : [],
    store.getStoryEnrichmentsByIds(input.itemIds),
  ]);
  const scores = await store.getStoryCategoryScoresByIds(input.itemIds, [
    ...new Set(rules.map((rule) => rule.normalizedHash)),
  ]);

  return new Map(
    input.itemIds.map((itemId) => {
      const byHash = new Map(
        (scores.get(itemId) ?? []).map((score) => [
          score.predicateHash,
          score.probability,
        ]),
      );
      const categoryScores: StoryCategoryScoreDto[] = [];
      for (const rule of rules) {
        const probability = byHash.get(rule.normalizedHash);
        if (probability === undefined || probability < minProbability) continue;
        categoryScores.push({
          ruleId: rule.id,
          slug: rule.slug,
          name: rule.name,
          shortLabel: shortCategoryLabel(rule.name),
          isPreset: rule.isPreset,
          probability,
        });
      }
      categoryScores.sort((a, b) => b.probability - a.probability);
      const enrichment = enrichments.get(itemId);
      return [
        itemId,
        {
          categoryScores,
          mirrors: enrichment?.mirrors ?? [],
          tweetPreview: enrichment?.tweetPreview ?? null,
        },
      ];
    }),
  );
}

export function withStoryTopics<T extends { readonly id: number }>(
  items: readonly T[],
  topics: ReadonlyMap<number, StoryTopics>,
): (T & StoryTopics)[] {
  return items.map((item) => ({
    ...item,
    ...(topics.get(item.id) ?? NO_TOPICS),
  }));
}
