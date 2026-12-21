import type { OnlinePlayerSummary } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  CreativePlotSnapshot,
  DomainSnapshots,
  EconomyFlowSnapshot,
  EconomySummarySnapshot,
  SeasonalSnapshot,
  ServerHealthSnapshot,
  ShopMarketSnapshot,
  StargateNetworkSnapshot,
} from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";
import type { IngestBatch } from "@shepherdjerred/storm-stats/shared/ingest-events.ts";
import {
  DAY_MS,
  HOUR_MS,
  toPacificDay,
} from "@shepherdjerred/storm-stats/server/time.ts";
import {
  DEMO_RWF_BOT_SPECS,
  DEMO_RWF_MAPS,
  DEMO_TOWNS_V3,
} from "./domains-catalog.ts";

export function buildDemoHealthSnapshot(
  capturedMs: number,
  onlineCount: number,
  rand: () => number,
  isLatest: boolean,
): ServerHealthSnapshot {
  const tps1m = isLatest
    ? 19.96
    : Math.round((19.45 + rand() * 0.55) * 100) / 100;
  const tps5m = Math.round((19.55 + rand() * 0.45) * 100) / 100;
  const tps15m = Math.round((19.65 + rand() * 0.35) * 100) / 100;
  const msptAvg =
    Math.round((14.2 + rand() * 9.5 + onlineCount * 0.45) * 100) / 100;
  const msptP95 = Math.round((msptAvg + 6.5 + rand() * 6) * 100) / 100;
  const msptMax = Math.round((msptP95 + 8 + rand() * 12) * 100) / 100;
  const dayTicks = Math.floor((capturedMs / 50) % 24_000);
  const moonPhase = Math.floor(capturedMs / DAY_MS) % 8;
  const windmillRaining = isLatest || rand() < 0.25;

  return {
    tps1m,
    tps5m,
    tps15m,
    msptAvg,
    msptP95,
    msptMax,
    heapUsedMb: Math.round(4100 + onlineCount * 85 + rand() * 1100),
    heapMaxMb: 12_288,
    activeBots: isLatest ? 6 : Math.round(2 + rand() * 6),
    activeRwfMatches: isLatest ? 1 : rand() < 0.45 ? 1 : 0,
    activeArenaRuns: isLatest ? 1 : rand() < 0.35 ? 1 : 0,
    windmillRaining,
    windmillThundering: false,
    moonPhase,
    worlds: [
      {
        world: "frontier",
        players: Math.max(1, Math.ceil(onlineCount * 0.45)),
        loadedChunks: Math.round(620 + onlineCount * 38),
        entities: Math.round(480 + onlineCount * 24),
        dayTime: dayTicks,
        raining: windmillRaining,
        thundering: false,
      },
      {
        world: "world",
        players: Math.max(0, Math.floor(onlineCount * 0.2)),
        loadedChunks: Math.round(340 + onlineCount * 15),
        entities: Math.round(210 + onlineCount * 10),
        dayTime: dayTicks,
        raining: windmillRaining,
        thundering: false,
      },
      {
        world: "skylands",
        players: Math.max(0, Math.floor(onlineCount * 0.15)),
        loadedChunks: 280,
        entities: 165,
        dayTime: dayTicks,
        raining: false,
        thundering: false,
      },
      {
        world: "creative",
        players: Math.max(0, Math.floor(onlineCount * 0.1)),
        loadedChunks: 210,
        entities: 74,
        dayTime: 6000,
        raining: false,
        thundering: false,
      },
      {
        world: "rwf",
        players: Math.max(0, Math.floor(onlineCount * 0.1)),
        loadedChunks: 145,
        entities: 92,
        dayTime: 12_000,
        raining: false,
        thundering: false,
      },
    ],
  };
}

export function buildDemoEconomySummary(
  nowMs: number,
  totalPlayerCrystals: number,
  totalRwfCredits: number,
  rand: () => number,
): EconomySummarySnapshot {
  const reasons = [
    "shop_trade",
    "quest_reward",
    "arena_payout",
    "town_upkeep",
    "shard_forge",
  ] as const;
  const dailyFlows: EconomyFlowSnapshot[] = [];
  for (let d = 13; d >= 0; d -= 1) {
    const day = toPacificDay(nowMs - d * DAY_MS);
    for (const reason of reasons) {
      const inflows =
        reason === "town_upkeep" || reason === "shard_forge"
          ? 0
          : Math.round(1200 + rand() * 5800);
      const outflows =
        reason === "quest_reward" || reason === "arena_payout"
          ? 0
          : Math.round(800 + rand() * 4400);
      dailyFlows.push({
        day,
        reason,
        inflows,
        outflows,
        net: inflows - outflows,
      });
    }
  }

  return {
    totalPlayerCrystals,
    totalTownCrystals: DEMO_TOWNS_V3.reduce((s, t) => s + t.treasury, 0),
    totalRwfCredits,
    activeChestShops: 64,
    dailyFlows,
  };
}

export function buildDemoDomainSnapshots(
  capturedAt: string,
  players: readonly {
    readonly index: number;
    readonly uuid: string;
    readonly name: string;
  }[],
): DomainSnapshots {
  const pick = (idx: number) =>
    players[idx] ?? {
      index: 1,
      uuid: "57040000-0000-4000-8000-000000000001",
      name: "Jerred",
    };

  const shopMarket: ShopMarketSnapshot = {
    windowDays: 30,
    activeChestShops: 64,
    totalTrades: 1482,
    totalVolume: 286_400,
    topItems: [
      {
        material: "STORM_SHARD",
        trades: 214,
        quantity: 642,
        volume: 96_300,
        avgPrice: 150,
        buyCount: 162,
        sellCount: 52,
      },
      {
        material: "DIAMOND",
        trades: 198,
        quantity: 1580,
        volume: 47_400,
        avgPrice: 30,
        buyCount: 140,
        sellCount: 58,
      },
      {
        material: "NETHERITE_INGOT",
        trades: 86,
        quantity: 142,
        volume: 42_600,
        avgPrice: 300,
        buyCount: 70,
        sellCount: 16,
      },
      {
        material: "EXPERIENCE_BOTTLE",
        trades: 245,
        quantity: 4820,
        volume: 28_920,
        avgPrice: 6,
        buyCount: 210,
        sellCount: 35,
      },
      {
        material: "ENCHANTED_GOLDEN_APPLE",
        trades: 64,
        quantity: 112,
        volume: 22_400,
        avgPrice: 200,
        buyCount: 54,
        sellCount: 10,
      },
      {
        material: "SHULKER_SHELL",
        trades: 92,
        quantity: 318,
        volume: 19_080,
        avgPrice: 60,
        buyCount: 74,
        sellCount: 18,
      },
    ],
    topMerchants: [
      {
        uuid: pick(0).uuid,
        name: pick(0).name,
        shopsCount: 12,
        trades: 384,
        revenue: 74_200,
      },
      {
        uuid: pick(1).uuid,
        name: pick(1).name,
        shopsCount: 10,
        trades: 312,
        revenue: 61_850,
      },
      {
        uuid: pick(2).uuid,
        name: pick(2).name,
        shopsCount: 9,
        trades: 268,
        revenue: 49_400,
      },
      {
        uuid: pick(6).uuid,
        name: pick(6).name,
        shopsCount: 8,
        trades: 224,
        revenue: 41_900,
      },
      {
        uuid: pick(8).uuid,
        name: pick(8).name,
        shopsCount: 7,
        trades: 176,
        revenue: 32_650,
      },
    ],
  };

  const creativePlots: CreativePlotSnapshot[] = [
    {
      plotX: 0,
      plotZ: 0,
      ownerUuid: pick(0).uuid,
      ownerName: pick(0).name,
      name: "Storm Spire Observatory",
      description:
        "Copper-domed sky observatory overlooking the central plaza.",
      biome: "meadow",
      worldX: 64,
      worldZ: 64,
      avgRating: 4.9,
      ratingCount: 18,
      trustedCount: 4,
    },
    {
      plotX: 1,
      plotZ: 0,
      ownerUuid: pick(8).uuid,
      ownerName: pick(8).name,
      name: "Opal Botanical Conservatory",
      description:
        "Glasshouse terraced gardens with cherry and lush cave flora.",
      biome: "cherry_grove",
      worldX: 192,
      worldZ: 64,
      avgRating: 4.85,
      ratingCount: 14,
      trustedCount: 3,
    },
    {
      plotX: -1,
      plotZ: 1,
      ownerUuid: pick(1).uuid,
      ownerName: pick(1).name,
      name: "Skyship Drydock",
      description:
        "Floating keel frame and rigging workshop for Skylands airships.",
      biome: "windswept_hills",
      worldX: -64,
      worldZ: 192,
      avgRating: 4.7,
      ratingCount: 11,
      trustedCount: 2,
    },
    {
      plotX: 2,
      plotZ: -1,
      ownerUuid: pick(2).uuid,
      ownerName: pick(2).name,
      name: "Basalt Forge Cathedral",
      description: "Nether-inspired industrial foundry with lava aqueducts.",
      // Owners who never pick a biome leave it unset, as on the live server.
      biome: null,
      worldX: 320,
      worldZ: -64,
      avgRating: 4.6,
      ratingCount: 9,
      trustedCount: 2,
    },
  ];

  const stargateNetworks: StargateNetworkSnapshot[] = [
    {
      name: "central",
      kind: "public",
      ownerName: null,
      townName: null,
      gateCount: 14,
    },
    {
      name: "altaria-express",
      kind: "town",
      ownerName: "Jerred",
      townName: "Altaria",
      gateCount: 6,
    },
    {
      name: "karthil-skyline",
      kind: "town",
      ownerName: "AetherialKite",
      townName: "Karthil",
      gateCount: 5,
    },
    {
      name: "frost-circuit",
      kind: "town",
      ownerName: "ValkyrieFrost",
      townName: "Frost Falls",
      gateCount: 4,
    },
    {
      name: "nether-rail",
      kind: "private",
      ownerName: "NetherNomad",
      townName: null,
      gateCount: 3,
    },
  ];

  const seasonal: SeasonalSnapshot = {
    timeZone: "America/Los_Angeles",
    activeEvents: [
      {
        id: "winterfest",
        title: "Winterfest",
        theme: "snowfall",
        currency: "snowflakes",
        firstDay: "2026-12-01",
        lastDay: "2026-12-31",
        inGracePeriod: false,
        activities: [
          {
            id: "snowball-drive",
            name: "Snowball Drive",
            kind: "goal",
            total: 3650,
            target: 5000,
            participants: 14,
            leaders: [
              { uuid: pick(0).uuid, name: pick(0).name, value: 840 },
              { uuid: pick(1).uuid, name: pick(1).name, value: 690 },
              { uuid: pick(2).uuid, name: pick(2).name, value: 520 },
            ],
          },
          {
            id: "advent-doors",
            name: "Advent Calendar",
            kind: "doors",
            total: 162,
            target: 24,
            participants: 12,
            leaders: [
              { uuid: pick(0).uuid, name: pick(0).name, value: 21 },
              { uuid: pick(8).uuid, name: pick(8).name, value: 19 },
            ],
          },
          {
            id: "present-hunt",
            name: "Present Hunt",
            kind: "hunt",
            total: 98,
            target: 12,
            participants: 11,
            leaders: [
              { uuid: pick(1).uuid, name: pick(1).name, value: 12 },
              { uuid: pick(6).uuid, name: pick(6).name, value: 10 },
            ],
          },
        ],
      },
    ],
    upcomingEvents: [
      {
        id: "spring-bloom",
        title: "Spring Bloom",
        firstDay: "2027-03-20",
        lastDay: "2027-04-05",
      },
    ],
  };

  return {
    capturedAt,
    shopMarket,
    creativePlots,
    stargateNetworks,
    rwfBots: [...DEMO_RWF_BOT_SPECS],
    rwfMaps: [...DEMO_RWF_MAPS],
    seasonal,
  };
}

export function buildDemoHealthHistoryBatches(opts: {
  readonly nowMs: number;
  readonly onlineTemplate: readonly OnlinePlayerSummary[];
  readonly nextBatchId: () => string;
  readonly rand: () => number;
}): IngestBatch[] {
  const batches: IngestBatch[] = [];
  for (let hoursAgo = 7 * 24; hoursAgo >= 2; hoursAgo -= 2) {
    const sampleMs = opts.nowMs - hoursAgo * HOUR_MS;
    const sampleIso = new Date(sampleMs).toISOString();
    const onlineCount = Math.max(2, Math.round(5 + opts.rand() * 9));
    const startedIso = new Date(sampleMs - HOUR_MS).toISOString();
    batches.push({
      schemaVersion: 3,
      batchId: opts.nextBatchId(),
      serverName: "The Storm",
      sentAt: sampleIso,
      events: [],
      playerSnapshots: [],
      serverSnapshot: {
        capturedAt: sampleIso,
        onlinePlayers: opts.onlineTemplate
          .slice(0, onlineCount)
          .map((p) => ({ ...p, sessionStartedAt: startedIso })),
        maxPlayers: 64,
        townsCount: DEMO_TOWNS_V3.length,
        towns: [...DEMO_TOWNS_V3],
        health: buildDemoHealthSnapshot(
          sampleMs,
          onlineCount,
          opts.rand,
          false,
        ),
        economy: null,
      },
      domainSnapshots: null,
    });
  }
  return batches;
}
