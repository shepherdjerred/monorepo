import type { Exclusion, NameCorrection } from "./roster.ts";

/**
 * Reviewed, hand-made inputs to the legacy roster. Every entry records its
 * evidence. The generator fails when an entry no longer matches the archives
 * (a stale correction or exclusion), so nothing here can pass silently.
 */

/** Archived names that are not valid account names, with the account name to use. */
export const NAME_CORRECTIONS: readonly NameCorrection[] = [
  {
    uuid: "ec6d6d83-9e87-4999-aef0-0f09f2bc7fa4",
    archived: "SoulVanquisher ",
    name: "SoulVanquisher",
    reason:
      "main-map1-2015-07-09 is the only archive with this player and its bukkit.lastKnownName " +
      "carries a trailing space; account names cannot contain spaces.",
  },
];

/** UUIDs a cross-check source names that are not player accounts. None so far. */
export const EXCLUSIONS: readonly Exclusion[] = [];
