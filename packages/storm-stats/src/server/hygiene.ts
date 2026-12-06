/**
 * Known non-human / automated-probe identities filtered from human analytics.
 *
 * - Citizens2 NPCs always generate RFC 4122 version-2 UUIDs (character 15 is '2').
 *   Real Mojang accounts are v4, offline accounts are v3, and Floodgate Bedrock
 *   accounts are v0 (`00000000-0000-0000-0009-...`).
 * - Known server-list monitor bots (such as `MCList`) complete a ~34s join/quit
 *   probe and should remain inspectable in staff views without skewing human
 *   KPI averages or first-session engagement.
 */
export const MONITOR_BOT_UUIDS: readonly string[] = [
  // MCList server-list availability checker (DE, ~34s periodic join/quit probes).
  "807ed616-a77d-4a4a-9a0f-b3932ed1bbee",
];

const MONITOR_BOT_UUID_SET = new Set(MONITOR_BOT_UUIDS);

export function isCitizensNpcUuid(uuid: string | null | undefined): boolean {
  return (
    uuid !== null &&
    uuid !== undefined &&
    uuid.length >= 15 &&
    uuid.charAt(14) === "2"
  );
}

export function isMonitorBotUuid(uuid: string): boolean {
  return MONITOR_BOT_UUID_SET.has(uuid.toLowerCase());
}

/** Excludes known monitor bots from player-keyed maps before computing human summaries. */
export function filterHumanEntries<T>(entries: ReadonlyMap<string, T>): T[] {
  const result: T[] = [];
  for (const [uuid, value] of entries) {
    if (!isMonitorBotUuid(uuid)) {
      result.push(value);
    }
  }
  return result;
}

/**
 * SQLite predicate fragment (`IN (...)`) for excluding known monitor bot UUIDs.
 * Every entry is a static lowercase UUID literal from `MONITOR_BOT_UUIDS`.
 */
export const MONITOR_BOT_UUIDS_SQL_LIST = MONITOR_BOT_UUIDS.map(
  (uuid) => `'${uuid}'`,
).join(", ");
