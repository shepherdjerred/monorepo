import type { HnBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import type { HnRankSnapshotSummary } from "@shepherdjerred/orange/shared/types.ts";
import type { HnUpstream, UpstreamStory } from "./hn-upstream/types.ts";
import type { HnStore, UpsertStoryRankInput } from "./store-types.ts";

const TOP_STORY_LIMIT = 100;
const FRONT_PAGE_RANK_LIMIT = 30;
const BACKFILL_DAYS = 14;
const BACKFILL_BASELINE_RANK = 30;

function toRankInput(
  story: UpstreamStory,
  rank: number,
  currentRank: number | null,
): UpsertStoryRankInput {
  return {
    itemId: story.id,
    title: story.title,
    url: story.url,
    domain: story.domain,
    by: story.by,
    storyTime: new Date(story.time * 1000),
    rank,
    currentRank,
    score: story.score,
    descendants: story.descendants,
  };
}

export async function runRankSnapshot(deps: {
  readonly store: HnStore;
  readonly upstream: HnUpstream;
  readonly behavior: HnBehaviorConfig;
}): Promise<HnRankSnapshotSummary> {
  if (!(await deps.behavior.rankSnapshotEnabled())) {
    return {
      skippedByFlag: true,
      fetched: 0,
      upserted: 0,
      frontPageCount: 0,
      backfilled: 0,
    };
  }

  let backfilled = 0;
  if ((await deps.store.countStoryRankSnapshots()) === 0) {
    const historical =
      await deps.upstream.getRecentFrontPageBackfill(BACKFILL_DAYS);
    if (historical.length > 0) {
      backfilled = await deps.store.upsertStoryRankSnapshots(
        historical.map((story) =>
          toRankInput(story, BACKFILL_BASELINE_RANK, null),
        ),
        false,
      );
    }
  }

  const topIds = await deps.upstream.getTopStoryIds(TOP_STORY_LIMIT);
  const rankById = new Map<number, number>();
  for (const [index, id] of topIds.entries()) {
    if (!rankById.has(id)) {
      rankById.set(id, index + 1);
    }
  }

  const stories = await deps.upstream.getStoriesByIds(topIds);
  const inputs: UpsertStoryRankInput[] = [];
  let frontPageCount = 0;

  for (const story of stories) {
    const rank = rankById.get(story.id);
    if (rank === undefined) continue;
    if (rank <= FRONT_PAGE_RANK_LIMIT) {
      frontPageCount += 1;
    }
    inputs.push(toRankInput(story, rank, rank));
  }

  const upserted = await deps.store.upsertStoryRankSnapshots(inputs, true);

  return {
    skippedByFlag: false,
    fetched: stories.length,
    upserted,
    frontPageCount,
    backfilled,
  };
}
