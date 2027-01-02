import type {
  ADVANCEMENT_TABS,
  RwfMatchPlayer,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { IngestEvent } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import { ARENA_CLASSES, DEMO_RWF_KITS } from "./domains-players.ts";
import { DEMO_RWF_BOT_SPECS, DEMO_RWF_MAPS } from "./domains-catalog.ts";
import { HOUR_MS, MINUTE_MS } from "@shepherdjerred/storm-stats/server/time.ts";

type MinimalPlayer = {
  readonly index: number;
  readonly uuid: string;
  readonly name: string;
};

type DomainEventsInput = {
  readonly nowMs: number;
  readonly players: readonly MinimalPlayer[];
  readonly nextEventId: () => string;
  readonly deterministicUuid: (prefix: string, seq: number) => string;
  readonly rand: () => number;
};

function buildHumanMatchPlayer(opts: {
  readonly player: MinimalPlayer;
  readonly matchIdx: number;
  readonly slot: number;
  readonly winnerTeam: string;
  readonly durationMs: number;
  readonly rand: () => number;
}): RwfMatchPlayer {
  const { player, matchIdx, slot, winnerTeam, durationMs, rand } = opts;
  const team = slot < 2 ? "red" : "blue";
  const won = team === winnerTeam;
  const kills = 3 + Math.floor(rand() * 9);
  const deaths = 2 + Math.floor(rand() * 6);
  const shotsFired = 32 + Math.floor(rand() * 48);
  return {
    uuid: player.uuid,
    name: player.name,
    team,
    kit:
      DEMO_RWF_KITS[(matchIdx * 4 + slot) % DEMO_RWF_KITS.length] ?? "Trooper",
    outcome: won ? "win" : "loss",
    kills,
    deaths,
    assists: 1 + Math.floor(rand() * 5),
    damageDealt: Math.round((kills * 26 + rand() * 40) * 10) / 10,
    damageTaken: Math.round((deaths * 24 + rand() * 35) * 10) / 10,
    arms: team === "red" && slot === 0 ? 2 : Math.floor(rand() * 2),
    defuses: team === "blue" && slot === 2 ? 1 : 0,
    explosions: won && team === "red" && slot === 0 ? 1 : 0,
    streaksEarned: Math.floor(kills / 4),
    abilityUses: 4 + Math.floor(rand() * 8),
    shotsFired,
    shotsHit: Math.round(shotsFired * (0.3 + rand() * 0.25)),
    steaks: 2 + Math.floor(rand() * 5),
    timeAliveMs: Math.round(durationMs * (0.65 + rand() * 0.3)),
    creditsPaid: won ? 85 : 35,
  };
}

function buildBotMatchPlayer(opts: {
  readonly botName: string;
  readonly matchIdx: number;
  readonly botSlot: number;
  readonly winnerTeam: string;
  readonly durationMs: number;
  readonly rand: () => number;
}): RwfMatchPlayer {
  const { botName, matchIdx, botSlot, winnerTeam, durationMs, rand } = opts;
  const team = botSlot === 0 ? "red" : "blue";
  return {
    uuid: null,
    name: botName,
    team,
    kit:
      DEMO_RWF_KITS[(matchIdx + botSlot + 10) % DEMO_RWF_KITS.length] ??
      "Scout",
    outcome: team === winnerTeam ? "win" : "loss",
    kills: 2 + Math.floor(rand() * 6),
    deaths: 3 + Math.floor(rand() * 5),
    assists: 1 + Math.floor(rand() * 3),
    damageDealt: 112.5,
    damageTaken: 134,
    arms: botSlot === 0 ? 1 : 0,
    defuses: botSlot === 1 ? 1 : 0,
    explosions: 0,
    streaksEarned: 0,
    abilityUses: 3,
    shotsFired: 40,
    shotsHit: 14,
    steaks: 2,
    timeAliveMs: Math.round(durationMs * 0.7),
    creditsPaid: 0,
  };
}

function buildRwfMatchEvents(opts: DomainEventsInput): IngestEvent[] {
  const { nowMs, players, nextEventId, deterministicUuid, rand } = opts;
  const events: IngestEvent[] = [];

  for (let m = 0; m < 8; m += 1) {
    const matchId = deterministicUuid("f0000001", m + 1);
    const mapSpec = DEMO_RWF_MAPS[m % DEMO_RWF_MAPS.length];
    const endedMs = nowMs - (m * 7 + 1) * HOUR_MS;
    const durationMs = (5 + Math.floor(rand() * 4)) * MINUTE_MS;
    const startedMs = endedMs - durationMs;
    const winnerTeam = m % 3 === 0 ? "blue" : "red";
    const matchPlayers: RwfMatchPlayer[] = [];

    for (let slot = 0; slot < 4; slot += 1) {
      const player = players[(m * 3 + slot) % Math.min(players.length, 14)];
      if (player !== undefined) {
        matchPlayers.push(
          buildHumanMatchPlayer({
            player,
            matchIdx: m,
            slot,
            winnerTeam,
            durationMs,
            rand,
          }),
        );
      }
    }
    for (let b = 0; b < 2; b += 1) {
      const bot = DEMO_RWF_BOT_SPECS[(m + b) % DEMO_RWF_BOT_SPECS.length];
      if (bot !== undefined) {
        matchPlayers.push(
          buildBotMatchPlayer({
            botName: bot.displayName,
            matchIdx: m,
            botSlot: b,
            winnerTeam,
            durationMs,
            rand,
          }),
        );
      }
    }

    events.push({
      type: "rwf_match_completed",
      eventId: nextEventId(),
      occurredAt: new Date(endedMs).toISOString(),
      matchId,
      mapId: mapSpec?.mapId ?? "citadel",
      startedAt: new Date(startedMs).toISOString(),
      endedAt: new Date(endedMs).toISOString(),
      durationMs,
      winnerTeam,
      endReason: winnerTeam === "red" ? "bomb_detonated" : "bomb_defused",
      humansCount: 4,
      botsCount: 2,
      players: matchPlayers,
    });
  }
  return events;
}

function buildArenaRunEvents(opts: DomainEventsInput): IngestEvent[] {
  const { nowMs, players, nextEventId, deterministicUuid, rand } = opts;
  const events: IngestEvent[] = [];

  for (let r = 0; r < 6; r += 1) {
    const runId = deterministicUuid("a0000001", r + 1);
    const endedMs = nowMs - (r * 9 + 2) * HOUR_MS;
    const startedMs = endedMs - 14 * MINUTE_MS;
    const isSurvival = r % 3 === 2;
    // A survival arena has no final wave, so no run there is a victory.
    const victory = !isSurvival && r % 2 === 0;
    const participants = [0, 1, 2].map((offset) => {
      const p = players[(r * 2 + offset) % Math.min(players.length, 12)];
      return {
        uuid: p?.uuid ?? "57040000-0000-4000-8000-000000000001",
        name: p?.name ?? "Jerred",
        arenaClass:
          ARENA_CLASSES[(r + offset) % ARENA_CLASSES.length] ?? "Knight",
        kills: 24 + Math.floor(rand() * 45),
        deaths: victory ? Math.floor(rand() * 2) : 2 + Math.floor(rand() * 3),
        crystalsEarned: victory ? 450 : 180,
        vaultsClaimed: victory ? 2 : 1,
        survivalXp: isSurvival ? 240 + Math.floor(rand() * 180) : 0,
      };
    });

    events.push({
      type: "arena_run_completed",
      eventId: nextEventId(),
      occurredAt: new Date(endedMs).toISOString(),
      runId,
      arenaId: isSurvival ? "settlement" : "colosseum",
      mode: isSurvival ? "survival" : "classic",
      startedAt: new Date(startedMs).toISOString(),
      endedAt: new Date(endedMs).toISOString(),
      wavesCleared: victory ? 30 + r * 4 : 14 + r * 3,
      victory,
      ominousTier: r % 4,
      players: participants,
    });
  }
  return events;
}

const SHARD_SPECS: readonly {
  readonly playerIdx: number;
  readonly material: string;
  readonly fromTier: number;
  readonly toTier: number;
  readonly outcome: "upgraded" | "failed" | "shattered";
  readonly shardsSpent: number;
}[] = [
  {
    playerIdx: 0,
    material: "NETHERITE_SWORD",
    fromTier: 4,
    toTier: 5,
    outcome: "upgraded",
    shardsSpent: 16,
  },
  {
    playerIdx: 1,
    material: "BOW",
    fromTier: 4,
    toTier: 5,
    outcome: "upgraded",
    shardsSpent: 16,
  },
  {
    playerIdx: 2,
    material: "MACE",
    fromTier: 3,
    toTier: 4,
    outcome: "upgraded",
    shardsSpent: 8,
  },
  {
    playerIdx: 3,
    material: "NETHERITE_CHESTPLATE",
    fromTier: 4,
    toTier: 5,
    outcome: "shattered",
    shardsSpent: 16,
  },
  {
    playerIdx: 4,
    material: "DIAMOND_AXE",
    fromTier: 2,
    toTier: 3,
    outcome: "upgraded",
    shardsSpent: 4,
  },
  {
    playerIdx: 5,
    material: "TRIDENT",
    fromTier: 3,
    toTier: 4,
    outcome: "failed",
    shardsSpent: 8,
  },
  {
    playerIdx: 6,
    material: "NETHERITE_PICKAXE",
    fromTier: 1,
    toTier: 2,
    outcome: "upgraded",
    shardsSpent: 2,
  },
  {
    playerIdx: 7,
    material: "MACE",
    fromTier: 2,
    toTier: 3,
    outcome: "failed",
    shardsSpent: 4,
  },
  {
    playerIdx: 0,
    material: "NETHERITE_HELMET",
    fromTier: 3,
    toTier: 4,
    outcome: "upgraded",
    shardsSpent: 8,
  },
  {
    playerIdx: 8,
    material: "DIAMOND_PICKAXE",
    fromTier: 0,
    toTier: 1,
    outcome: "upgraded",
    shardsSpent: 1,
  },
  {
    playerIdx: 9,
    material: "NETHERITE_AXE",
    fromTier: 3,
    toTier: 4,
    outcome: "shattered",
    shardsSpent: 8,
  },
  {
    playerIdx: 10,
    material: "NETHERITE_SWORD",
    fromTier: 2,
    toTier: 3,
    outcome: "upgraded",
    shardsSpent: 4,
  },
];

const ADVANCEMENT_SPECS: readonly {
  readonly playerIdx: number;
  readonly key: string;
  readonly namespace: "thestorm" | "minecraft";
  readonly tab: (typeof ADVANCEMENT_TABS)[number];
  readonly title: string;
}[] = [
  {
    playerIdx: 0,
    key: "thestorm:b_tracks/spellcaster/5",
    namespace: "thestorm",
    tab: "b_tracks",
    title: "Weirdmageddon",
  },
  {
    playerIdx: 1,
    key: "thestorm:d_spells/foci/20",
    namespace: "thestorm",
    tab: "d_spells",
    title: "Spellbinder: 20",
  },
  {
    playerIdx: 2,
    key: "thestorm:a_survival/shop/open",
    namespace: "thestorm",
    tab: "a_survival",
    title: "Open for business",
  },
  {
    playerIdx: 3,
    key: "thestorm:f_search/defuses/10",
    namespace: "thestorm",
    tab: "f_search",
    title: "Objective defuses 10",
  },
  {
    playerIdx: 4,
    key: "thestorm:e_arena/clear",
    namespace: "thestorm",
    tab: "e_arena",
    title: "No more room in hell",
  },
  {
    playerIdx: 5,
    key: "thestorm:c_skills/fishing/500",
    namespace: "thestorm",
    tab: "c_skills",
    title: "Super Rod",
  },
  {
    playerIdx: 6,
    key: "minecraft:adventure/kill_all_mobs",
    namespace: "minecraft",
    tab: "vanilla",
    title: "Monsters Hunted",
  },
  {
    playerIdx: 7,
    key: "thestorm:e_arena/boss/warden",
    namespace: "thestorm",
    tab: "e_arena",
    title: "Warden",
  },
  {
    playerIdx: 8,
    key: "thestorm:b_tracks/mechanic/5",
    namespace: "thestorm",
    tab: "b_tracks",
    title: "Observer block",
  },
  {
    playerIdx: 10,
    key: "minecraft:end/dragon_breath",
    namespace: "minecraft",
    tab: "vanilla",
    title: "You Need a Mint",
  },
];

export function buildDemoDomainEvents(opts: DomainEventsInput): IngestEvent[] {
  const events: IngestEvent[] = [
    ...buildRwfMatchEvents(opts),
    ...buildArenaRunEvents(opts),
  ];

  for (const [idx, spec] of SHARD_SPECS.entries()) {
    const p = opts.players[spec.playerIdx] ?? opts.players[0];
    if (p !== undefined) {
      events.push({
        type: "shard_upgrade",
        eventId: opts.nextEventId(),
        occurredAt: new Date(
          opts.nowMs - (idx * 5 + 1) * HOUR_MS,
        ).toISOString(),
        playerUuid: p.uuid,
        playerName: p.name,
        itemMaterial: spec.material,
        fromTier: spec.fromTier,
        toTier: spec.toTier,
        outcome: spec.outcome,
        shardsSpent: spec.shardsSpent,
        world: "frontier",
      });
    }
  }

  for (const [idx, spec] of ADVANCEMENT_SPECS.entries()) {
    const p = opts.players[spec.playerIdx] ?? opts.players[0];
    if (p !== undefined) {
      events.push({
        type: "advancement_unlocked",
        eventId: opts.nextEventId(),
        occurredAt: new Date(
          opts.nowMs - (idx * 3 + 1) * HOUR_MS,
        ).toISOString(),
        playerUuid: p.uuid,
        playerName: p.name,
        advancementKey: spec.key,
        namespace: spec.namespace,
        tab: spec.tab,
        title: spec.title,
      });
    }
  }

  return events;
}
