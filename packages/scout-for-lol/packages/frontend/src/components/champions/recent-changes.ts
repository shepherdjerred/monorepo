import { getRecentChampionChanges } from "@scout-for-lol/data/data-dragon/patch-changes.ts";
import type {
  RecentChange,
  RecentChangePatch,
} from "@scout-for-lol/data/data-dragon/patch-changes-recent.ts";
import {
  abilityTrigger,
  type GameFactTrigger,
} from "@scout-for-lol/data/game-facts/trigger.ts";
import type { ChampionSlice } from "#src/lib/champion-meta/snapshot.ts";
import type { SnapshotIndex } from "#src/lib/champion-meta/snapshot-v2-schema.ts";

/**
 * "Recent changes" on a champion page: the champion's own lines from the
 * newest patch notes, with the lines of the items its builds use in the
 * patches where the champion itself changed.
 */

/** How many of the newest patches in the notes are searched. */
export const RECENT_CHANGE_PATCHES = 8;

/**
 * The items of the slice's builds, most played first: every build path, what
 * is bought after the core, and the boots. The notes do not tie an item to a
 * champion, so the build data is what says a nerfed item matters here.
 */
export function buildItemIds(slice: ChampionSlice): number[] {
  const paths = slice.buildPaths
    .toSorted((a, b) => b.games - a.games)
    .flatMap((path) => path.itemIds);
  const after = (slice.itemsAfterCore ?? [])
    .toSorted((a, b) => b.games - a.games)
    .map((entry) => entry.itemId);
  const boots = (slice.boots ?? [])
    .toSorted((a, b) => b.games - a.games)
    .map((entry) => entry.itemId);
  return [...new Set([...paths, ...after, ...boots])];
}

/**
 * Ages are measured from the last day the snapshot's games were played, not
 * from the day the page is built, so a rebuild of the same snapshot writes the
 * same page.
 */
export function ageReference(index: SnapshotIndex): Date {
  if (index.source === null) {
    throw new Error(
      "A champion page is built from a snapshot that has a source",
    );
  }
  return new Date(`${index.source.lastDay}T00:00:00Z`);
}

export type RecentChangesModel = {
  patches: RecentChangePatch[];
  windowPatches: number;
  now: Date;
};

export function recentChangesModel(input: {
  championId: number;
  slice: ChampionSlice;
  index: SnapshotIndex;
}): RecentChangesModel {
  const { championId, slice, index } = input;
  return {
    patches: getRecentChampionChanges({
      championId,
      patches: RECENT_CHANGE_PATCHES,
      itemIds: buildItemIds(slice),
    }),
    windowPatches: RECENT_CHANGE_PATCHES,
    now: ageReference(index),
  };
}

/**
 * The tooltip a change row's name opens: the item, or the ability it sits
 * under. Base stats and headings that name no slot (Aphelios' weapons) have
 * none.
 */
export function changeTrigger(
  change: RecentChange,
  championId: number,
): GameFactTrigger | undefined {
  if (change.subject.kind === "item") {
    return {
      kind: "item",
      key: change.subject.id.toString(),
      name: change.subject.name,
    };
  }
  const { ability } = change;
  if (ability?.slot === undefined || ability.slot === null) return undefined;
  // LeBlanc's recast is the one "RW" slot; the tooltip is her ultimate's.
  return abilityTrigger(
    championId,
    ability.slot === "RW" ? "R" : ability.slot,
    ability.name,
  );
}
