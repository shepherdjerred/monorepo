import { ADVANCEMENT_TABS } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";

/**
 * Which advancements may be listed with a name beside them. Nothing that names a
 * player says where they have been, so an advancement that does is left out: a visit to a
 * world, or a quest or set of field notes that belongs to one place.
 *
 * Minecraft's own advancements are left out entirely by the query: many of them
 * name places.
 */
const PLACELESS_JOURNAL =
  /^thestorm:a_survival\/journal\/(?:(?:daily|weekly|notes)_\d+|all_finales)$/u;

export function revealsPlace(key: string): boolean {
  if (key.startsWith("thestorm:a_survival/worlds/")) return true;
  return (
    key.startsWith("thestorm:a_survival/journal/") &&
    !PLACELESS_JOURNAL.test(key)
  );
}

/**
 * The advancement that opens a tab: the one with no parent in the plugin's
 * catalog. Joining grants them all, so listing them says only that someone
 * joined.
 */
export function opensTab(key: string): boolean {
  return ADVANCEMENT_TABS.some((tab) => key === `thestorm:${tab}`);
}
