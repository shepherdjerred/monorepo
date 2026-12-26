import type { HnBehaviorConfig } from "@shepherdjerred/orange/config.ts";
import type { HnRankSnapshotSummary } from "@shepherdjerred/orange/shared/types.ts";
import type {
  HnUpstream,
  UpstreamStory,
} from "@shepherdjerred/orange/server/hn-upstream/types.ts";
import {
  DAY_MS,
  FRONT_PAGE_SIZE,
  utcDayKey,
  utcDayStart,
} from "./selection.ts";
import type {
  HnStore,
  UpsertStoryRankInput,
} from "@shepherdjerred/orange/server/store-types.ts";

const TOP_STORY_LIMIT = 100;
const BACKFILL_DAYS = 14;
// About 75 to 120 stories reach the front page on a normal day.
const THIN_DAY_STORIES = 60;
const BACKFILL_DAY_STORIES = 80;
const SCORE_REFRESH_MS = 2 * DAY_MS;

function toRankInput(
  story: UpstreamStory,
  placement: Pick<UpsertStoryRankInput, "rank" | "currentRank" | "frontPageAt">,
): UpsertStoryRankInput {
  return {
    itemId: story.id,
    title: story.title,
    url: story.url,
    domain: story.domain,
    by: story.by,
    storyTime: new Date(story.time * 1000),
    score: story.score,
    descendants: story.descendants,
    ...placement,
  };
}

type SnapshotDeps = {
  readonly store: HnStore;
  readonly upstream: HnUpstream;
};

/**
 * Fills past days that hold too few stories, such as those before Orange
 * started or during an outage. A filled day is no longer thin, so each is
 * fetched once.
 */
async function backfillThinDays(
  { store, upstream }: SnapshotDeps,
  now: Date,
): Promise<number> {
  const today = utcDayStart(now);
  const from = new Date(today.getTime() - BACKFILL_DAYS * DAY_MS);
  const known = await store.listFrontPageStories(from, today);
  const counts = new Map<string, number>();
  for (const { frontPageAt } of known) {
    if (frontPageAt === null) continue;
    const day = utcDayKey(frontPageAt);
    counts.set(day, (counts.get(day) ?? 0) + 1);
  }
  const thinDays = Array.from({ length: BACKFILL_DAYS }, (_, index) =>
    utcDayKey(new Date(from.getTime() + index * DAY_MS)),
  ).filter((day) => (counts.get(day) ?? 0) < THIN_DAY_STORIES);

  let backfilled = 0;
  for (const day of thinDays) {
    const stories = await upstream.getTopStoriesByDay(
      day,
      BACKFILL_DAY_STORIES,
    );
    if (stories.length === 0) continue;
    backfilled += await store.upsertStoryRankSnapshots(
      stories.map((story) =>
        toRankInput(story, {
          rank: FRONT_PAGE_SIZE,
          currentRank: null,
          frontPageAt: new Date(story.time * 1000),
        }),
      ),
      false,
    );
  }
  return backfilled;
}

/**
 * Current scores for recent stories that have left the top list. Daily top
 * stories are chosen by score, so a stale one would rank a story too low.
 */
async function refreshFallenStories(
  { store, upstream }: SnapshotDeps,
  now: Date,
  topIds: ReadonlySet<number>,
): Promise<UpsertStoryRankInput[]> {
  const recent = await store.listFrontPageStories(
    new Date(now.getTime() - SCORE_REFRESH_MS),
    now,
  );
  const fallen = new Map(
    recent
      .filter((row) => !topIds.has(row.itemId))
      .map((row) => [row.itemId, row]),
  );
  const stories = await upstream.getStoriesByIds([...fallen.keys()]);
  return stories.flatMap((story) => {
    const row = fallen.get(story.id);
    if (row === undefined) return [];
    return toRankInput(story, {
      rank: row.bestRank,
      currentRank: null,
      frontPageAt: row.frontPageAt,
    });
  });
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

  const now = new Date();
  const backfilled = await backfillThinDays(deps, now);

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
    if (rank <= FRONT_PAGE_SIZE) {
      frontPageCount += 1;
    }
    inputs.push(
      toRankInput(story, {
        rank,
        currentRank: rank,
        frontPageAt: rank <= FRONT_PAGE_SIZE ? now : null,
      }),
    );
  }
  inputs.push(...(await refreshFallenStories(deps, now, new Set(topIds))));

  const upserted = await deps.store.upsertStoryRankSnapshots(inputs, true);

  return {
    skippedByFlag: false,
    fetched: stories.length,
    upserted,
    frontPageCount,
    backfilled,
  };
}
