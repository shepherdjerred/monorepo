/** How things the server names read on a page. */
import { formatArenaLabel, formatTrackLevel } from "./format.ts";

/** A tier inside a sentence, such as "tier IV". */
export function formatTier(tier: number): string {
  return formatTrackLevel(tier).replace("Level", "tier");
}

/** Items named in the plural, which take no "a": "netherite boots". */
export function isPluralItem(name: string): boolean {
  return /(?:boots|leggings)$/iu.test(name);
}

/** An item's name inside a sentence: "an iron sword", "netherite boots". */
export function withArticle(name: string): string {
  if (isPluralItem(name)) return name;
  return /^[aeiou]/iu.test(name) ? `an ${name}` : `a ${name}`;
}

/** A Storm Shard tier by name, such as "Storm Shard tier IV". */
export function formatShardTier(tier: number): string {
  return `Storm Shard ${formatTier(tier)}`;
}

/** An arena's name inside a sentence: "beat the Colosseum". */
export function formatArenaInSentence(id: string): string {
  return formatArenaLabel(id).replace(/^The /u, "the ");
}
