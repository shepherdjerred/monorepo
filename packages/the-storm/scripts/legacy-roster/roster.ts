import type { PlayerFile } from "./player-data.ts";

/** One published world archive, as `archive/catalog.json` and `published.json` describe it. */
export type Archive = { id: string; date: string; sha256: string };

/** The player files one archive holds. */
export type ArchivePlayers = {
  archive: Archive;
  players: readonly PlayerFile[];
};

/**
 * An old forum account. `uuid` is the Minecraft account the forum recovery
 * evidence tied it to; without one, the forum name must equal exactly one
 * archived account name. `forumId` is the original forum's account id.
 */
export type ForumIdentity = {
  forumId: number;
  forumName: string;
  uuid: string | undefined;
};

export type RosterRow = {
  uuid: string;
  name: string;
  firstArchive: string;
  forumName: string | undefined;
};

/** A UUID some repository-owned legacy data names as a player, and where. */
export type RequiredPlayer = { uuid: string; source: string };

/** A UUID that a source names but that is not a player account, with the recorded reason. */
export type Exclusion = { uuid: string; reason: string };

/**
 * A reviewed fix for an archived name that is not a valid account name. The
 * archive must still record exactly `archived`, or generation fails.
 */
export type NameCorrection = {
  uuid: string;
  archived: string;
  name: string;
  reason: string;
};

/** Minecraft account names: 1–16 letters, digits or underscores. */
const ACCOUNT_NAME = /^\w{1,16}$/u;

const COLUMNS = "uuid,name,first_archive,forum_name";

const UUID = /^[\da-f]{8}-[\da-f]{4}-[\da-f]{4}-[\da-f]{4}-[\da-f]{12}$/u;
const FORUM_NAME = /^[^\s,#][^\n\r,]*$/u;

/** Archives oldest first; archives from the same day order by id. */
export function chronological(
  archives: readonly ArchivePlayers[],
): ArchivePlayers[] {
  return archives.toSorted(
    (left, right) =>
      left.archive.date.localeCompare(right.archive.date) ||
      left.archive.id.localeCompare(right.archive.id),
  );
}

type Seen = { firstArchive: string; name: string | undefined };

function observe(archives: readonly ArchivePlayers[]): Map<string, Seen> {
  const seen = new Map<string, Seen>();
  for (const { archive, players } of chronological(archives)) {
    const inArchive = new Set<string>();
    for (const player of players) {
      if (!UUID.test(player.uuid)) {
        throw new Error(
          `${archive.id}: ${player.uuid} is not a lowercase UUID`,
        );
      }
      if (inArchive.has(player.uuid)) {
        throw new Error(`${archive.id}: ${player.uuid} appears twice`);
      }
      inArchive.add(player.uuid);
      const earlier = seen.get(player.uuid);
      // The newest archive that recorded a name wins, so the roster carries the
      // name the player last used on The Storm.
      seen.set(player.uuid, {
        firstArchive: earlier?.firstArchive ?? archive.id,
        name: player.name ?? earlier?.name,
      });
    }
  }
  return seen;
}

function forumNames(
  forum: readonly ForumIdentity[],
  named: ReadonlyMap<string, string>,
): Map<string, string> {
  const byName = new Map<string, string[]>();
  for (const [uuid, name] of named) {
    byName.set(name, [...(byName.get(name) ?? []), uuid]);
  }
  const result = new Map<string, string>();
  // A player with several forum accounts keeps the oldest (lowest forum id).
  const oldestFirst = forum.toSorted(
    (left, right) => left.forumId - right.forumId,
  );
  for (const identity of oldestFirst) {
    if (!FORUM_NAME.test(identity.forumName)) {
      throw new Error(
        `forum name ${JSON.stringify(identity.forumName)} cannot be a CSV field`,
      );
    }
    let uuid = identity.uuid;
    if (uuid === undefined) {
      const matches = byName.get(identity.forumName) ?? [];
      if (matches.length !== 1) {
        throw new Error(
          `forum account ${identity.forumName} has no Minecraft UUID and matches ${String(matches.length)} archived names`,
        );
      }
      uuid = matches[0];
    }
    if (uuid === undefined || !named.has(uuid)) {
      continue;
    }
    if (!result.has(uuid)) {
      result.set(uuid, identity.forumName);
    }
  }
  return result;
}

/** Every archived player, sorted by UUID, with the forum name the recovery evidence gives. */
export function buildRoster(
  archives: readonly ArchivePlayers[],
  forum: readonly ForumIdentity[],
  corrections: readonly NameCorrection[],
): RosterRow[] {
  const seen = observe(archives);
  for (const correction of corrections) {
    const player = seen.get(correction.uuid);
    if (player?.name !== correction.archived) {
      throw new Error(
        `Stale name correction: ${correction.uuid} is not archived as ${JSON.stringify(correction.archived)}`,
      );
    }
    if (!ACCOUNT_NAME.test(correction.name)) {
      throw new Error(
        `Name correction for ${correction.uuid} is not a valid account name`,
      );
    }
    player.name = correction.name;
  }
  const unnamed = [...seen]
    .filter(([, player]) => player.name === undefined)
    .map(([uuid]) => uuid);
  if (unnamed.length > 0) {
    throw new Error(
      `No archive records a name for: ${unnamed.toSorted().join(", ")}`,
    );
  }
  const named = new Map(
    [...seen].map(([uuid, player]) => [uuid, player.name ?? ""]),
  );
  const invalid = [...named].filter(([, name]) => !ACCOUNT_NAME.test(name));
  if (invalid.length > 0) {
    throw new Error(
      `Archived names that are not account names (add a reviewed correction): ${invalid
        .map(([uuid, name]) => `${uuid} ${JSON.stringify(name)}`)
        .join(", ")}`,
    );
  }
  const forumByUuid = forumNames(forum, named);
  return [...seen]
    .map(([uuid, player]) => ({
      uuid,
      name: player.name ?? "",
      firstArchive: player.firstArchive,
      forumName: forumByUuid.get(uuid),
    }))
    .toSorted((left, right) => left.uuid.localeCompare(right.uuid));
}

/**
 * Fails, listing every gap, unless each UUID the repository's legacy data
 * names is on the roster or excluded with a recorded reason.
 */
export function crossCheck(
  roster: readonly RosterRow[],
  required: readonly RequiredPlayer[],
  exclusions: readonly Exclusion[],
): Map<string, number> {
  const known = new Set(roster.map((row) => row.uuid));
  const excluded = new Set(exclusions.map((exclusion) => exclusion.uuid));
  const missing = new Map<string, Set<string>>();
  const checked = new Map<string, Set<string>>();
  for (const { uuid, source } of required) {
    if (!UUID.test(uuid)) {
      throw new Error(
        `${source} names ${JSON.stringify(uuid)}, which is not a lowercase UUID`,
      );
    }
    checked.set(source, (checked.get(source) ?? new Set()).add(uuid));
    if (!known.has(uuid) && !excluded.has(uuid)) {
      missing.set(uuid, (missing.get(uuid) ?? new Set()).add(source));
    }
  }
  const requiredIds = new Set(required.map((player) => player.uuid));
  const stale = exclusions.filter(
    (exclusion) =>
      known.has(exclusion.uuid) || !requiredIds.has(exclusion.uuid),
  );
  if (stale.length > 0) {
    throw new Error(
      `Stale exclusions (on the roster or named by no source): ${stale.map((exclusion) => exclusion.uuid).join(", ")}`,
    );
  }
  if (missing.size > 0) {
    const lines = [...missing]
      .toSorted(([left], [right]) => left.localeCompare(right))
      .map(
        ([uuid, sources]) =>
          `  ${uuid} (${[...sources].toSorted().join(", ")})`,
      );
    throw new Error(
      `${String(missing.size)} legacy player(s) are in no archive:\n${lines.join("\n")}`,
    );
  }
  return new Map([...checked].map(([source, uuids]) => [source, uuids.size]));
}

/** The bundled CSV: `#` provenance lines, the column header, then one row per player. */
export function renderCsv(
  provenance: readonly string[],
  roster: readonly RosterRow[],
): string {
  const rows = roster.map((row) => {
    if (!ACCOUNT_NAME.test(row.name)) {
      throw new Error(
        `${row.uuid} has an invalid name ${JSON.stringify(row.name)}`,
      );
    }
    return [row.uuid, row.name, row.firstArchive, row.forumName ?? ""].join(
      ",",
    );
  });
  return [...provenance.map((line) => `# ${line}`), COLUMNS, ...rows, ""].join(
    "\n",
  );
}
