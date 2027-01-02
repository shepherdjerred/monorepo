/** How things the server names read on a page. */
import { formatArenaLabel, formatTrackLevel } from "./format.ts";

/** A tier inside a sentence, such as "tier IV". */
export function formatTier(tier: number): string {
  return formatTrackLevel(tier).replace("Level", "tier");
}

/** A Storm Shard tier by name, such as "Storm Shard tier IV". */
export function formatShardTier(tier: number): string {
  return `Storm Shard ${formatTier(tier)}`;
}

/** An arena's name inside a sentence: "beat the Colosseum". */
export function formatArenaInSentence(id: string): string {
  return formatArenaLabel(id).replace(/^The /u, "the ");
}
