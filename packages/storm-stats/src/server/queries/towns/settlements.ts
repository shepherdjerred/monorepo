import type { Database } from "bun:sqlite";
import type { PlayerHomeKind } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type { TownSummarySnapshot } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import {
  TownLandSchema,
  type Settlement,
} from "@shepherdjerred/storm-stats/shared/next/towns.ts";
import {
  countedPlayers,
  topPlayers,
} from "@shepherdjerred/storm-stats/server/next/rules/rankings.ts";
import { playedSinceRecordsBegan } from "@shepherdjerred/storm-stats/server/next/rules/records-began.ts";
import { STATS_START_AT } from "@shepherdjerred/storm-stats/server/next/rules/since-2026.ts";
import { parsePlayerHomeKind } from "@shepherdjerred/storm-stats/server/player-activity.ts";
import { loadTownsDirectory } from "@shepherdjerred/storm-stats/server/queries/economy.ts";
import {
  loadSkinHashLookup,
  type SkinHashLookup,
} from "@shepherdjerred/storm-stats/server/queries/skin-hashes.ts";
import { toPacificDay } from "@shepherdjerred/storm-stats/server/time.ts";

export type MemberRow = {
  uuid: string;
  name: string;
  crystals: number;
  power_level: number;
  skills_json: string;
  town_name: string;
  town_kind: string | null;
  /** 1 when they have played since records began. */
  active: number;
};

/** A town or camp the site shows, with what it takes to describe one. */
export type ShownSettlement = {
  readonly summary: Settlement;
  readonly stored: TownSummarySnapshot;
  /** Members who have played since records began, most skill power first. */
  readonly roster: readonly MemberRow[];
  /** The same, with those who have no known name, for sums. */
  readonly residents: readonly MemberRow[];
};

const memberKey = (kind: PlayerHomeKind | null, name: string) =>
  `${kind ?? ""} ${name}`;

/**
 * Everyone living somewhere who counts and has played since records began,
 * named or not: the same people the Economy page's richest towns add up.
 */
function loadResidents(db: Database): Map<string, MemberRow[]> {
  const rows = db
    .query<MemberRow, []>(
      `SELECT player_uuid AS uuid, player_name AS name, crystals, power_level,
              skills_json, town_name, town_kind,
              ${playedSinceRecordsBegan("player_gameplay.player_uuid")} AS active
       FROM player_gameplay
       WHERE town_name IS NOT NULL
       ORDER BY power_level DESC, player_name, player_uuid`,
    )
    .all();
  return Map.groupBy(
    countedPlayers(rows).filter(({ active }) => active === 1),
    (row) => memberKey(parsePlayerHomeKind(row.town_kind), row.town_name),
  );
}

type LandRow = { name: string; world: string; chunks: string };

const ChunksSchema = TownLandSchema.shape.chunks;

/** Each town's claimed chunks, by its name. */
function loadTownLand(db: Database): Map<string, Settlement["land"]> {
  const rows = db
    .query<LandRow, []>(
      `SELECT town_details.name, town_land.world, town_land.chunks_json AS chunks
       FROM town_land
       JOIN town_details USING (town_id)
       WHERE town_details.kind = 'town'
       ORDER BY town_land.world`,
    )
    .all();
  return new Map(
    [...Map.groupBy(rows, ({ name }) => name)].map(([name, lands]) => [
      name,
      lands.map(({ world, chunks }) => {
        const stored: unknown = JSON.parse(chunks);
        return { world, chunks: ChunksSchema.parse(stored) };
      }),
    ]),
  );
}

function summarize(
  db: Database,
  stored: TownSummarySnapshot & { readonly kind: "town" | "camp" },
  residents: readonly MemberRow[],
  lookups: {
    readonly skinHashOf: SkinHashLookup;
    readonly land: ReadonlyMap<string, Settlement["land"]>;
  },
): ShownSettlement {
  const { skinHashOf, land } = lookups;
  const roster = topPlayers(db, residents, residents.length);
  const owner = roster.find(({ name }) => name === stored.ownerName);
  return {
    stored,
    roster,
    residents,
    summary: {
      name: stored.name,
      kind: stored.kind,
      world: stored.homeWorld,
      // The game's "home" of a town is the middle of its claims.
      landMiddle:
        stored.claims === 0 || stored.homeX === null || stored.homeZ === null
          ? null
          : { x: stored.homeX, z: stored.homeZ },
      owner:
        owner === undefined
          ? null
          : {
              uuid: owner.uuid,
              name: owner.name,
              skinHash: skinHashOf(owner.uuid),
            },
      members: stored.members,
      claims: stored.claims,
      land: stored.kind === "town" ? (land.get(stored.name) ?? []) : [],
      founded:
        stored.createdAt === null || stored.createdAt < STATS_START_AT
          ? null
          : toPacificDay(stored.createdAt),
      listedMembers: roster.length,
      skillPower: residents.reduce((sum, row) => sum + row.power_level, 0),
      crystals: residents.reduce((sum, row) => sum + row.crystals, 0),
    },
  };
}

/**
 * The towns and camps on the current map, most land first. Towns kept from
 * older maps arrive as `heritage` (until the game stops sending them), and the
 * import dated some of them late in 2026, so dates say nothing. A town without
 * land or a home is listed only while someone in it still plays.
 */
export function loadSettlements(db: Database): ShownSettlement[] {
  const residents = loadResidents(db);
  const skinHashOf = loadSkinHashLookup(db);
  const land = loadTownLand(db);
  return loadTownsDirectory(db)
    .flatMap((stored) => {
      const { kind } = stored;
      if (kind === "heritage") return [];
      const living = residents.get(memberKey(kind, stored.name)) ?? [];
      const current =
        stored.claims > 0 || stored.homeWorld !== null || living.length > 0;
      return current
        ? [summarize(db, { ...stored, kind }, living, { skinHashOf, land })]
        : [];
    })
    .toSorted(
      (a, b) =>
        b.summary.claims - a.summary.claims ||
        b.summary.members - a.summary.members ||
        a.summary.name.localeCompare(b.summary.name),
    );
}
