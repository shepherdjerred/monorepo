import type { WorldBucket } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  ProtectionDenialRow,
  ProtectionDenialsEvent,
  TravelRoute,
  WorldChangeAnomaly,
  WorldChangeCause,
  WorldChangeEvent,
} from "@shepherdjerred/storm-stats/shared/travel-contract.ts";
import {
  DAY_MS,
  HOUR_MS,
  MINUTE_MS,
} from "@shepherdjerred/storm-stats/server/time.ts";
import { createDeterministicPrng } from "./prng.ts";

type DemoTravelPlayer = {
  readonly uuid: string;
  readonly name: string;
};

type DemoHop = {
  readonly fromWorld: WorldBucket;
  readonly toWorld: WorldBucket;
  readonly cause: WorldChangeCause;
  readonly route: TravelRoute | null;
  readonly netherOrigin: WorldBucket | null;
  readonly anomaly: WorldChangeAnomaly | null;
};

function hop(
  fromWorld: WorldBucket,
  toWorld: WorldBucket,
  cause: WorldChangeCause,
  extra: Partial<Pick<DemoHop, "route" | "netherOrigin" | "anomaly">> = {},
): DemoHop {
  return {
    fromWorld,
    toWorld,
    cause,
    route: extra.route ?? null,
    netherOrigin: extra.netherOrigin ?? null,
    anomaly: extra.anomaly ?? null,
  };
}

/** Ordinary travel, weighted by repetition. */
const ROUTINE_HOPS: readonly DemoHop[] = [
  hop("frontier", "world_nether", "nether_portal", {
    netherOrigin: "frontier",
  }),
  hop("frontier", "world_nether", "nether_portal", {
    netherOrigin: "frontier",
  }),
  hop("world_nether", "frontier", "nether_portal", {
    netherOrigin: "frontier",
  }),
  hop("world_nether", "frontier", "nether_portal", {
    netherOrigin: "frontier",
  }),
  hop("map2", "world_nether", "nether_portal", { netherOrigin: "map2" }),
  hop("world_nether", "map2", "nether_portal", { netherOrigin: "map2" }),
  hop("frontier", "world", "plugin", { route: "spawn" }),
  hop("frontier", "world", "plugin", { route: "spawn" }),
  hop("world", "frontier", "plugin", { route: "travel_hub" }),
  hop("world", "map2", "plugin", { route: "travel_hub" }),
  hop("world", "frontier", "plugin", { route: "home" }),
  hop("world", "frontier", "plugin", { route: "rtp" }),
  hop("frontier", "map2", "plugin", { route: "tpa" }),
  hop("map2", "frontier", "plugin", { route: "back" }),
  hop("world", "skylands", "plugin", { route: "warp" }),
  hop("frontier", "map2", "plugin", { route: "stargate" }),
  hop("frontier", "world_the_end", "end_portal"),
  hop("world_the_end", "frontier", "end_portal"),
  hop("world_nether", "frontier", "respawn"),
];

const UNEXPECTED_HOPS: readonly DemoHop[] = [
  hop("world_nether", "map2", "nether_portal", {
    netherOrigin: "frontier",
    anomaly: "nether_origin_mismatch",
  }),
  hop("world_nether", "frontier", "nether_portal", {
    anomaly: "nether_origin_missing",
  }),
  hop("frontier", "skylands", "ender_pearl", {
    anomaly: "unsanctioned_entry",
  }),
];

const DENIAL_TEMPLATES: readonly Omit<ProtectionDenialRow, "count">[] = [
  { action: "break", reason: "claim", land: "town" },
  { action: "build", reason: "claim", land: "town" },
  { action: "open_container", reason: "claim", land: "town" },
  { action: "interact", reason: "claim", land: "camp" },
  { action: "break", reason: "region", land: "region" },
  { action: "attack_player", reason: "pvp_off_here", land: "region" },
  { action: "attack_player", reason: "victim_pvp_off", land: "none" },
  { action: "open_container", reason: "locked", land: "none" },
  { action: "damage_entity", reason: "others_pet", land: "unknown" },
];

const DEMO_TRAVEL_DAYS = 30;
const DENIAL_WINDOW_MS = 5 * MINUTE_MS;

function buildDayWorldChanges(
  dayStartMs: number,
  players: readonly DemoTravelPlayer[],
  rand: () => number,
  nextEventId: () => string,
): WorldChangeEvent[] {
  const events: WorldChangeEvent[] = [];
  const count = 12 + Math.floor(rand() * 18);
  for (let i = 0; i < count; i += 1) {
    const player = players[Math.floor(rand() * players.length)];
    const unexpected = rand() < 0.04;
    const pool = unexpected ? UNEXPECTED_HOPS : ROUTINE_HOPS;
    const chosen = pool[Math.floor(rand() * pool.length)];
    if (player === undefined || chosen === undefined) {
      continue;
    }
    events.push({
      type: "world_change",
      eventId: nextEventId(),
      occurredAt: new Date(
        dayStartMs + Math.floor(rand() * (DAY_MS - MINUTE_MS)),
      ).toISOString(),
      playerUuid: player.uuid,
      playerName: player.name,
      ...chosen,
      unexpected: chosen.anomaly !== null,
    });
  }
  return events;
}

function buildDayDenials(
  dayStartMs: number,
  rand: () => number,
  nextEventId: () => string,
): ProtectionDenialsEvent[] {
  const events: ProtectionDenialsEvent[] = [];
  for (let hour = 2; hour < 24; hour += 3) {
    const denials = DENIAL_TEMPLATES.filter(() => rand() < 0.45).map((row) => ({
      ...row,
      count: 1 + Math.floor(rand() * 9),
    }));
    if (denials.length === 0) {
      continue;
    }
    const windowEndMs = dayStartMs + hour * HOUR_MS;
    events.push({
      type: "protection_denials",
      eventId: nextEventId(),
      occurredAt: new Date(windowEndMs).toISOString(),
      windowStart: new Date(windowEndMs - DENIAL_WINDOW_MS).toISOString(),
      denials,
    });
  }
  return events;
}

/**
 * Thirty days of world changes and protection refusal windows. Uses its own
 * PRNG so the rest of the demo data stays identical with or without it.
 */
export function buildDemoTravelEvents(opts: {
  readonly nowMs: number;
  readonly players: readonly DemoTravelPlayer[];
  readonly nextEventId: () => string;
}): (WorldChangeEvent | ProtectionDenialsEvent)[] {
  const rand = createDeterministicPrng(20_261_216);
  const events: (WorldChangeEvent | ProtectionDenialsEvent)[] = [];
  for (let daysAgo = DEMO_TRAVEL_DAYS - 1; daysAgo >= 0; daysAgo -= 1) {
    // Each demo day ends an hour before now, so nothing is in the future.
    const dayStartMs = opts.nowMs - (daysAgo + 1) * DAY_MS - HOUR_MS;
    events.push(
      ...buildDayWorldChanges(dayStartMs, opts.players, rand, opts.nextEventId),
      ...buildDayDenials(dayStartMs, rand, opts.nextEventId),
    );
  }
  return events;
}
