import type { Database } from "bun:sqlite";
import {
  NEW_PLAYER_JOURNEY_WINDOWS,
  type NewPlayerJourney,
  type NewPlayerJourneyBasis,
  type NewPlayerJourneyDistribution,
  type NewPlayerJourneyStep,
  type NewPlayerJourneyStepKey,
  type NewPlayerJourneyWindow,
  type NewPlayerJourneyWindowKey,
} from "@shepherdjerred/storm-stats/shared/activity-contract.ts";
import { ANALYTICS_EXCLUDED_UUIDS_SQL_LIST } from "@shepherdjerred/storm-stats/server/hygiene.ts";
import {
  addCalendarDays,
  safePercent,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";

type JourneyResources = {
  readonly food: number;
  readonly logs: number;
  readonly craftingTables: number;
  readonly cobblestone: number;
  readonly stonePickaxes: number;
  readonly coal: number;
  readonly iron: number;
  readonly ironSmelted: number;
  readonly ironPickaxes: number;
  readonly diamonds: number;
  readonly bedSleeps: number;
  readonly interactions: number;
};

/** One human player with every journey input; null means "no snapshot row". */
type JourneyPlayer = {
  readonly firstSeenAt: string;
  readonly firstSeenDay: string;
  readonly vanilla: {
    readonly blocksMined: number;
    readonly blocksPlaced: number;
  } | null;
  readonly resources: JourneyResources | null;
  readonly homesCount: number | null;
  readonly gameplay: { readonly townName: string | null } | null;
  readonly leftSpawnAt: string | null;
};

type JourneyRowSql = {
  readonly first_seen_at: string;
  readonly blocks_mined: number | null;
  readonly blocks_placed: number | null;
  readonly resources_uuid: string | null;
  readonly food: number;
  readonly logs: number;
  readonly crafting_tables: number;
  readonly cobblestone: number;
  readonly stone_pickaxes: number;
  readonly coal: number;
  readonly iron: number;
  readonly iron_smelted: number;
  readonly iron_pickaxes: number;
  readonly diamonds: number;
  readonly bed_sleeps: number;
  readonly interactions: number;
  readonly homes_count: number | null;
  readonly gameplay_uuid: string | null;
  readonly town_name: string | null;
  readonly left_spawn_at: string | null;
};

type StepDefinition = {
  readonly key: NewPlayerJourneyStepKey;
  readonly label: string;
  readonly basis: NewPlayerJourneyBasis;
  readonly reached: (player: JourneyPlayer) => boolean;
};

function resourceStep(
  key: NewPlayerJourneyStepKey,
  label: string,
  field: keyof JourneyResources,
): StepDefinition {
  return {
    key,
    label,
    basis: "resources",
    reached: (player) => (player.resources?.[field] ?? 0) > 0,
  };
}

/** "Ever reached" per step, in display order; steps are not strictly sequential. */
const JOURNEY_STEPS: readonly StepDefinition[] = [
  { key: "joined", label: "Joined", basis: "cohort", reached: () => true },
  {
    key: "leftSpawn",
    label: "Left Spawn",
    basis: "journeyTracking",
    reached: (player) => player.leftSpawnAt !== null,
  },
  {
    key: "brokeBlock",
    label: "Broke a block",
    basis: "vanillaStats",
    reached: (player) => (player.vanilla?.blocksMined ?? 0) > 0,
  },
  {
    key: "placedBlock",
    label: "Placed a block",
    basis: "vanillaStats",
    reached: (player) => (player.vanilla?.blocksPlaced ?? 0) > 0,
  },
  resourceStep("food", "Got food", "food"),
  resourceStep("logs", "Got logs", "logs"),
  resourceStep("craftingTable", "Crafted a crafting table", "craftingTables"),
  resourceStep("cobblestone", "Got cobblestone", "cobblestone"),
  resourceStep("stonePickaxe", "Crafted a stone pickaxe", "stonePickaxes"),
  resourceStep("coal", "Got coal", "coal"),
  resourceStep("iron", "Got iron", "iron"),
  resourceStep("ironSmelted", "Smelted iron", "ironSmelted"),
  resourceStep("ironPickaxe", "Crafted an iron pickaxe", "ironPickaxes"),
  resourceStep("bedSlept", "Slept in a bed", "bedSleeps"),
  resourceStep("diamonds", "Got diamonds", "diamonds"),
  {
    key: "setHome",
    label: "Set a home",
    basis: "worldExtras",
    reached: (player) => (player.homesCount ?? 0) > 0,
  },
  {
    key: "joinedTown",
    label: "Joined a town",
    basis: "gameplay",
    reached: (player) => (player.gameplay?.townName ?? null) !== null,
  },
];

const WINDOW_SPANS: Readonly<Record<NewPlayerJourneyWindowKey, number | null>> =
  {
    "30d": 30,
    "90d": 90,
    all: null,
  };

function isEligible(
  player: JourneyPlayer,
  basis: NewPlayerJourneyBasis,
  trackedSince: string | null,
): boolean {
  switch (basis) {
    case "cohort":
      return true;
    case "journeyTracking":
      return trackedSince !== null && player.firstSeenAt >= trackedSince;
    case "vanillaStats":
      return player.vanilla !== null;
    case "resources":
      return player.resources !== null;
    case "worldExtras":
      return player.homesCount !== null;
    case "gameplay":
      return player.gameplay !== null;
  }
}

function toJourneyPlayer(row: JourneyRowSql): JourneyPlayer {
  return {
    firstSeenAt: row.first_seen_at,
    firstSeenDay: toPacificDay(row.first_seen_at),
    vanilla:
      row.blocks_mined === null || row.blocks_placed === null
        ? null
        : { blocksMined: row.blocks_mined, blocksPlaced: row.blocks_placed },
    resources:
      row.resources_uuid === null
        ? null
        : {
            food: row.food,
            logs: row.logs,
            craftingTables: row.crafting_tables,
            cobblestone: row.cobblestone,
            stonePickaxes: row.stone_pickaxes,
            coal: row.coal,
            iron: row.iron,
            ironSmelted: row.iron_smelted,
            ironPickaxes: row.iron_pickaxes,
            diamonds: row.diamonds,
            bedSleeps: row.bed_sleeps,
            interactions: row.interactions,
          },
    homesCount: row.homes_count,
    gameplay: row.gameplay_uuid === null ? null : { townName: row.town_name },
    leftSpawnAt: row.left_spawn_at,
  };
}

function loadJourneyPlayers(db: Database): JourneyPlayer[] {
  return db
    .query<JourneyRowSql, []>(
      `SELECT p.first_seen_at,
              v.blocks_mined, v.blocks_placed,
              r.player_uuid AS resources_uuid,
              r.food, r.logs, r.crafting_tables, r.cobblestone,
              r.stone_pickaxes, r.coal, r.iron, r.iron_smelted,
              r.iron_pickaxes, r.diamonds, r.bed_sleeps, r.interactions,
              w.homes_count,
              g.player_uuid AS gameplay_uuid, g.town_name,
              j.left_spawn_at
       FROM players p
       LEFT JOIN player_vanilla_stats v ON v.player_uuid = p.uuid
       LEFT JOIN player_resources r ON r.player_uuid = p.uuid
       LEFT JOIN player_world_extras w ON w.player_uuid = p.uuid
       LEFT JOIN player_gameplay g ON g.player_uuid = p.uuid
       LEFT JOIN player_journey j ON j.player_uuid = p.uuid
       WHERE p.uuid NOT IN (${ANALYTICS_EXCLUDED_UUIDS_SQL_LIST})`,
    )
    .all()
    .map((row) => toJourneyPlayer(row));
}

/** Linear-interpolated quantile of an ascending list, rounded to 0.1. */
function quantile(sorted: readonly number[], q: number): number {
  if (sorted.length === 0) {
    return 0;
  }
  const position = (sorted.length - 1) * q;
  const lower = Math.floor(position);
  const upper = Math.ceil(position);
  const low = sorted[lower] ?? 0;
  const high = sorted[upper] ?? low;
  return Math.round((low + (high - low) * (position - lower)) * 10) / 10;
}

function distribution(values: readonly number[]): NewPlayerJourneyDistribution {
  const sorted = [...values].sort((a, b) => a - b);
  return {
    players: sorted.length,
    median: quantile(sorted, 0.5),
    p75: quantile(sorted, 0.75),
  };
}

function buildSteps(
  cohort: readonly JourneyPlayer[],
  trackedSince: string | null,
): NewPlayerJourneyStep[] {
  return JOURNEY_STEPS.map((step) => {
    let eligible = 0;
    let reached = 0;
    for (const player of cohort) {
      if (!isEligible(player, step.basis, trackedSince)) {
        continue;
      }
      eligible += 1;
      if (step.reached(player)) {
        reached += 1;
      }
    }
    return {
      key: step.key,
      label: step.label,
      basis: step.basis,
      reached,
      eligible,
      percent: safePercent(reached, eligible),
    };
  });
}

function buildWindow(
  players: readonly JourneyPlayer[],
  window: NewPlayerJourneyWindowKey,
  todayPacific: string,
  trackedSince: string | null,
): NewPlayerJourneyWindow {
  const span = WINDOW_SPANS[window];
  const sinceDay =
    span === null ? null : addCalendarDays(todayPacific, -(span - 1));
  const cohort = players.filter(
    (player) =>
      player.firstSeenDay <= todayPacific &&
      (sinceDay === null || player.firstSeenDay >= sinceDay),
  );
  const vanilla = cohort.flatMap((player) =>
    player.vanilla === null ? [] : [player.vanilla],
  );
  const interactions = cohort.flatMap((player) =>
    player.resources === null ? [] : [player.resources.interactions],
  );
  return {
    window,
    sinceDay,
    cohortSize: cohort.length,
    steps: buildSteps(cohort, trackedSince),
    blocksMined: distribution(vanilla.map((v) => v.blocksMined)),
    blocksPlaced: distribution(vanilla.map((v) => v.blocksPlaced)),
    interactions: distribution(interactions),
  };
}

/**
 * New-player journey funnel for players whose first session started in the
 * last 30 / 90 Pacific days or at any time (cohorts by `players.first_seen_at`,
 * like the weekly retention cohorts). Monitor bots are excluded.
 *
 * Eligibility is explicit per step: "Left Spawn" counts only players
 * first seen on/after the earliest `player_journey.tracked_since` (none when
 * tracking never started); data-backed steps count only players that have the
 * relevant snapshot row (vanilla stats, resources, world extras, gameplay).
 */
export function buildNewPlayerJourney(
  db: Database,
  todayPacific: string,
): NewPlayerJourney {
  // Tracking start is a server-wide fact, so every reporting player counts.
  const trackedSince =
    db
      .query<{ since: string | null }, []>(
        "SELECT MIN(tracked_since) AS since FROM player_journey",
      )
      .get()?.since ?? null;
  const players = loadJourneyPlayers(db);
  return {
    journeyTrackedSince: trackedSince,
    windows: NEW_PLAYER_JOURNEY_WINDOWS.map((window) =>
      buildWindow(players, window, todayPacific, trackedSince),
    ),
  };
}
