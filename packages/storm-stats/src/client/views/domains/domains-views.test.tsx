import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { describe, expect, test, vi } from "vitest";
import { STORM_SKILLS } from "@shepherdjerred/storm-stats/shared/contract.ts";
import type {
  EconomyOverviewResponse,
  MinigamesOverviewResponse,
  ProgressionOverviewResponse,
  ServerHealthResponse,
} from "@shepherdjerred/storm-stats/shared/domain-contracts.ts";
import { ViewerRoleContext } from "@shepherdjerred/storm-stats/web/api.ts";
import { EconomyView } from "./economy-view.tsx";
import { MinigamesView } from "./minigames-view.tsx";
import { ProgressionView } from "./progression-view.tsx";
import { ServerHealthView } from "./server-health-view.tsx";

const PLAYER_UUID = "069a79f4-44e9-4726-a5be-fca90e38aaf5";
const EVENT_UUID_1 = "11111111-1111-4111-8111-111111111111";
const EVENT_UUID_2 = "22222222-2222-4222-8222-222222222222";
const TIMESTAMP = "2026-12-01T18:00:00.000Z";

function renderWithQueryCache(
  url: string,
  payload: unknown,
  element: ReactNode,
): string {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  client.setQueryData(["storm-stats", "public", url], {
    kind: "data",
    value: payload,
  });
  try {
    return renderToStaticMarkup(
      <ViewerRoleContext value="public">
        <QueryClientProvider client={client}>{element}</QueryClientProvider>
      </ViewerRoleContext>,
    );
  } finally {
    client.clear();
  }
}

const PROGRESSION_FIXTURE: ProgressionOverviewResponse = {
  generatedAt: TIMESTAMP,
  kpis: {
    totalAdvancementsUnlocked: 1240,
    totalShardUpgrades: 88,
    stormVForged: 5,
    totalSpellCasts: 14_500,
    totalQuestPoints: 9320,
    totalBlocksMined: 2_450_000,
  },
  advancementTabSummary: [
    {
      tab: "a_survival",
      playersWithProgress: 42,
      avgUnlocked: 14.5,
      totalUnlocked: 609,
    },
    {
      tab: "f_search",
      playersWithProgress: 21,
      avgUnlocked: 6.2,
      totalUnlocked: 130,
    },
    {
      tab: "vanilla",
      playersWithProgress: 50,
      avgUnlocked: 22,
      totalUnlocked: 501,
    },
  ],
  advancementLeaders: [
    {
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      stormCount: 48,
      vanillaCount: 64,
      totalCount: 112,
    },
  ],
  recentAdvancements: [
    {
      eventId: EVENT_UUID_1,
      occurredAt: TIMESTAMP,
      playerUuid: PLAYER_UUID,
      playerName: "StormKnight",
      skinHash: null,
      advancementKey: "thestorm:a_survival/first_altar",
      namespace: "thestorm",
      tab: "a_survival",
      title: "Awaken the Windmill",
    },
  ],
  skillsByCategory: {
    mining: [
      {
        uuid: PLAYER_UUID,
        name: "StormKnight",
        skinHash: null,
        level: 92,
        xp: 480_120,
      },
    ],
  },
  trackDistribution: [
    { track: "spellcaster", players: 19, tierVCount: 4, primaryCount: 11 },
  ],
  trackMasters: [
    {
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      primaryTrack: "spellcaster",
      totalTrackLevels: 18,
      tracks: { spellcaster: 5, mechanic: 4 },
    },
  ],
  shardHallOfFame: [
    {
      eventId: EVENT_UUID_2,
      occurredAt: TIMESTAMP,
      playerUuid: PLAYER_UUID,
      playerName: "StormKnight",
      skinHash: null,
      itemMaterial: "NETHERITE_SWORD",
      fromTier: 4,
      toTier: 5,
      outcome: "upgraded",
      shardsSpent: 16,
    },
  ],
  shardTierCounts: [
    { tier: 1, upgraded: 40, failed: 5, shattered: 0 },
    { tier: 5, upgraded: 5, failed: 9, shattered: 3 },
  ],
  topSpells: [
    { spell: "chain_lightning", totalCasts: 3420, uniqueCasters: 17 },
  ],
  topSpellcasters: [
    {
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      spellCastsTotal: 1980,
      spellsUnlocked: 14,
      spellFociCount: 3,
    },
  ],
  questLeaders: [
    {
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      questsCompleted: 62,
      questPoints: 1840,
      collectionsCount: 17,
      dailyBounties: 31,
      weeklyBounties: 12,
    },
  ],
  vanillaLeaders: {
    blocksMined: [
      {
        uuid: PLAYER_UUID,
        name: "StormKnight",
        skinHash: null,
        value: 420_000,
      },
    ],
    oresMined: [
      { uuid: PLAYER_UUID, name: "StormKnight", skinHash: null, value: 18_500 },
    ],
    elytraKm: [
      { uuid: PLAYER_UUID, name: "StormKnight", skinHash: null, value: 245.6 },
    ],
    fishCaught: [
      { uuid: PLAYER_UUID, name: "StormKnight", skinHash: null, value: 640 },
    ],
    villagerTrades: [
      { uuid: PLAYER_UUID, name: "StormKnight", skinHash: null, value: 910 },
    ],
  },
};

const ECONOMY_FIXTURE: EconomyOverviewResponse = {
  generatedAt: TIMESTAMP,
  marketCapturedAt: TIMESTAMP,
  history: {
    currentStart: TIMESTAMP,
    previousStart: TIMESTAMP,
    tradeStart: null,
    tradeThrough: null,
    matchedItems: 0,
    previousItems: 0,
    currentItems: 0,
    priceIndex: null,
    sources: [],
    wealth: [],
  },
  supply: {
    totalPlayerCrystals: 850_000,
    totalTownCrystals: 310_000,
    totalRwfCredits: 125_400,
    activeChestShops: 74,
    totalTowns: 12,
    totalCamps: 9,
    totalCreativePlots: 38,
    totalStargates: 26,
  },
  dailyFlows: [
    {
      day: "2026-12-01",
      reason: "chest_shop",
      inflows: 12_500,
      outflows: 4100,
      net: 8400,
    },
  ],
  baltop: [
    {
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      crystals: 95_000,
      rwfCredits: 4200,
      townName: "Stormhold",
      townKind: "town",
    },
  ],
  shopMarket: {
    windowDays: 30,
    activeChestShops: 74,
    totalTrades: 920,
    totalVolume: 215_000,
    topItems: [
      {
        material: "DIAMOND_BLOCK",
        trades: 64,
        quantity: 256,
        volume: 38_400,
        avgPrice: 600,
        buyCount: 44,
        sellCount: 20,
      },
    ],
    topMerchants: [
      {
        uuid: PLAYER_UUID,
        name: "StormKnight",
        skinHash: null,
        shopsCount: 8,
        trades: 140,
        revenue: 52_000,
      },
    ],
  },
  towns: [
    {
      name: "Stormhold",
      members: 14,
      claims: 128,
      kind: "town",
      governorLevel: 4,
      treasury: 84_000,
      createdAt: TIMESTAMP,
      ownerName: "StormKnight",
      homeWorld: "world",
      homeX: 120,
      homeZ: -45,
      activeLeases: 3,
      stargates: 4,
    },
    {
      name: "Windmill Outpost",
      members: 3,
      claims: 12,
      kind: "camp",
      governorLevel: 1,
      treasury: 2500,
      createdAt: null,
      ownerName: null,
      homeWorld: null,
      homeX: null,
      homeZ: null,
      activeLeases: 0,
      stargates: 0,
    },
  ],
  stargateNetworks: [
    {
      name: "Central",
      kind: "public",
      ownerName: "StormKnight",
      townName: "Stormhold",
      gateCount: 11,
    },
  ],
  creativePlots: [
    {
      plotX: 2,
      plotZ: -1,
      ownerUuid: PLAYER_UUID,
      ownerName: "StormKnight",
      ownerSkinHash: null,
      name: "Sky Citadel",
      description: "Floating quartz fortress",
      biome: "cherry_grove",
      worldX: 512,
      worldZ: -256,
      avgRating: 4.8,
      ratingCount: 12,
      trustedCount: 4,
    },
  ],
};

const MINIGAMES_FIXTURE: MinigamesOverviewResponse = {
  generatedAt: TIMESTAMP,
  rwfKpis: {
    totalMatches: 412,
    totalKills: 9840,
    totalArms: 318,
    totalDefuses: 147,
    uniquePlayers: 64,
    activeMatches: 2,
  },
  rwfLeaders: [
    {
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      matches: 95,
      wins: 62,
      losses: 33,
      winRate: 65.3,
      kills: 710,
      assists: 140,
      deaths: 355,
      kdr: 2,
      winStreak: 4,
      bestWinStreak: 9,
      bestKillstreak: 14,
      arms: 38,
      defuses: 24,
      explosions: 29,
      damageDealt: 18_250,
      accuracyPercent: 41.2,
      kitsOwned: 18,
    },
  ],
  rwfKits: [
    {
      kit: "scout",
      matches: 210,
      wins: 118,
      winRate: 56.2,
      kills: 1420,
      assists: 320,
      deaths: 1180,
      kdr: 1.2,
      uniquePlayers: 34,
    },
  ],
  rwfMaps: [
    {
      mapId: "windmill_ridge",
      matches: 48,
      redWins: 25,
      blueWins: 21,
      draws: 2,
      avgDurationMs: 245_000,
      totalKills: 920,
      totalArms: 41,
      totalDefuses: 19,
    },
  ],
  rwfRecentMatches: [
    {
      matchId: "match-001",
      mapId: "windmill_ridge",
      startedAt: "2026-12-01T17:50:00.000Z",
      endedAt: TIMESTAMP,
      durationMs: 240_000,
      winnerTeam: "red",
      endReason: "bomb_detonated",
      humansCount: 6,
      botsCount: 4,
      mvpName: "StormKnight",
      mvpKills: 11,
    },
  ],
  rwfBots: [
    {
      personalityId: "bot-vanguard",
      displayName: "VanguardBot",
      matches: 150,
      wins: 81,
      kills: 620,
      deaths: 590,
      plants: 29,
      defuses: 17,
      mu: 28.45,
      sigma: 3.12,
    },
  ],
  arenaKpis: {
    totalRuns: 185,
    totalVictories: 14,
    highestWave: 72,
    totalVaultsClaimed: 93,
    activeRuns: 1,
  },
  arenaLeaders: [
    {
      arena: "colosseum",
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      bestWave: 72,
      runs: 28,
      victories: 6,
      vaultsClaimed: 24,
      favoriteClass: "paladin",
    },
  ],
  arenaRecentRuns: [
    {
      runId: "run-001",
      arenaId: "colosseum",
      mode: "classic",
      startedAt: "2026-12-01T17:20:00.000Z",
      endedAt: TIMESTAMP,
      wavesCleared: 72,
      victory: true,
      ominousTier: 2,
      playerCount: 4,
    },
  ],
  survivalArenaLeaders: [
    {
      arenaId: "rustworks",
      uuid: PLAYER_UUID,
      name: "StormKnight",
      skinHash: null,
      runs: 15,
      xp: 12_400,
      bestEvent: "storm_siege",
    },
  ],
};

function buildHealthFixture(overrides?: {
  readonly windmillRaining?: boolean;
  readonly windmillThundering?: boolean;
  readonly moonPhase?: number;
}): ServerHealthResponse {
  return {
    generatedAt: TIMESTAMP,
    window: "24h",
    connections: {
      bucketMinutes: 5,
      timeouts: 3,
      timedOutPlayers: 1,
      buckets: [
        {
          startedAt: "2026-12-01T16:55:00.000Z",
          endedAt: "2026-12-01T17:00:00.000Z",
          players: 8,
          measuredPlayers: 6,
          pingP50: 123,
          pingP95: 260,
          pingMax: 2700,
          timeouts: 3,
          timedOutPlayers: 1,
          minTps: 19.9,
          inspectAt: "2026-12-01T17:00:00.000Z",
        },
      ],
    },
    latest: {
      capturedAt: TIMESTAMP,
      tps1m: 19.95,
      tps5m: 19.91,
      tps15m: 19.88,
      msptAvg: 18.4,
      msptP95: 27.6,
      msptMax: 34.2,
      heapUsedMb: 6144,
      heapMaxMb: 12_288,
      activeBots: 4,
      activeRwfMatches: 1,
      activeArenaRuns: 1,
      windmillRaining: overrides?.windmillRaining ?? true,
      windmillThundering: overrides?.windmillThundering ?? false,
      moonPhase: overrides?.moonPhase ?? 0,
      worlds: [
        {
          world: "world",
          players: 12,
          loadedChunks: 1840,
          entities: 735,
          dayTime: 6000,
          raining: overrides?.windmillRaining ?? true,
          thundering: overrides?.windmillThundering ?? false,
        },
      ],
    },
    series: [
      {
        capturedAt: "2026-12-01T17:00:00.000Z",
        tps1m: 19.9,
        tps5m: 19.9,
        tps15m: 19.85,
        msptAvg: 17.2,
        msptP95: 24.1,
        msptMax: 31,
        heapUsedMb: 5800,
        heapMaxMb: 12_288,
        loadedChunks: 1750,
        entities: 700,
        onlinePlayers: 10,
        activeBots: 4,
      },
      {
        capturedAt: TIMESTAMP,
        tps1m: 19.95,
        tps5m: 19.91,
        tps15m: 19.88,
        msptAvg: 18.4,
        msptP95: 27.6,
        msptMax: 34.2,
        heapUsedMb: 6144,
        heapMaxMb: 12_288,
        loadedChunks: 1840,
        entities: 735,
        onlinePlayers: 12,
        activeBots: 4,
      },
    ],
  };
}

describe("domain views", () => {
  test("ProgressionView renders KPIs, advancement bars, 11 skills, shards, and quests", () => {
    const html = renderWithQueryCache(
      "/api/v1/progression",
      PROGRESSION_FIXTURE,
      <ProgressionView tab="advancements" onTabChange={vi.fn()} />,
    );
    expect(html).toContain("Storm Progression");
    expect(html).toContain("Total Advancements");
    expect(html).toContain("Storm Shards Forged");
    expect(html).toContain("5 Storm Vs");
    expect(html).toContain("Awaken the Windmill");
    expect(html).toContain("Search &amp; Destroy");
    expect(html).toContain("Windmill Altar Tier Breakdown");
    expect(html).toContain("Chain Lightning");
    expect(html).toContain("245.6 km");
    for (const skill of STORM_SKILLS) {
      expect(html.toLowerCase()).toContain(skill);
    }
  });

  test("EconomyView renders supply KPIs, market pulse, LiveMap links, and star ratings", () => {
    const html = renderWithQueryCache(
      "/api/v1/economy",
      ECONOMY_FIXTURE,
      <EconomyView tab="towns" onTabChange={vi.fn()} />,
    );
    expect(html).toContain("Economy, Towns &amp; Creative");
    expect(html).toContain("All shops (30d)");
    expect(html).toContain(
      'data-label="Unit price" class="num-col">150.00</td>',
    );
    expect(html).toContain("Diamond Block");
    expect(html).toContain("Stormhold");
    expect(html).toContain("https://livemap.ts-mc.net/#world:120:64:-45");
    expect(html).toContain('aria-label="View Stormhold on LiveMap"');
    expect(html).toContain('target="_blank"');
    expect(html).toContain('rel="noopener noreferrer"');
    expect(html).toContain("Sky Citadel");
    expect(html).toContain("4.8 ★ (12)");
    expect(html).toContain("https://livemap.ts-mc.net/#creative:512:64:-256");
  });

  test("MinigamesView renders RWF, bots, arena, and accessible match details without headings in summary", () => {
    const html = renderWithQueryCache(
      "/api/v1/minigames",
      MINIGAMES_FIXTURE,
      <MinigamesView tab="rwf" onTabChange={vi.fn()} />,
    );
    expect(html).toContain("Storm Minigames");
    expect(html).toContain("Search &amp; Destroy Career Leaderboard");
    expect(html).toContain("24-Kit Meta");
    expect(html).toContain("31-Map Stats");
    expect(html).toContain("Windmill Ridge");
    expect(html).toContain("VanguardBot");
    expect(html).toContain("28.45");
    expect(html).toContain("Colosseum 72-Wave Leaderboard");
    expect(html).toContain("Settlement / Rustworks Survival Arena");
    expect(html).toContain("match-scoreboard-details");
    expect(html).not.toMatch(/<details[^>]+name=/u);
    const summaries = html.match(/<summary>[\s\S]*?<\/summary>/gu) ?? [];
    expect(summaries.length).toBeGreaterThan(0);
    for (const summary of summaries) {
      expect(summary).not.toMatch(/<h[1-6]/u);
    }
  });

  test("arena leaderboards rank players within each arena under one heading", () => {
    const [knight] = MINIGAMES_FIXTURE.survivalArenaLeaders;
    if (knight === undefined) throw new Error("fixture has no survival leader");
    const html = renderWithQueryCache(
      "/api/v1/minigames",
      {
        ...MINIGAMES_FIXTURE,
        survivalArenaLeaders: [
          knight,
          { ...knight, uuid: EVENT_UUID_1, name: "Second", xp: 900 },
          { ...knight, uuid: EVENT_UUID_2, arenaId: "settlement", xp: 10 },
        ],
      },
      <MinigamesView tab="arena" onTabChange={vi.fn()} />,
    );
    const board = html.slice(
      html.indexOf("Survival Arena leaderboard</caption>"),
    );
    const groups = board.match(/<tbody>[\s\S]*?<\/tbody>/gu) ?? [];

    expect(groups).toHaveLength(2);
    expect(groups[1]).toContain("#1");
    expect(groups[1]).not.toContain("#2");
    expect(groups[0]).toMatch(/#1[\s\S]*StormKnight[\s\S]*#2[\s\S]*Second/u);
    expect(board).not.toContain('data-label="Arena"');
  });

  test("ServerHealthView renders Windmill Altar weather badges, moon phase, charts, and world telemetry", () => {
    const rainingHtml = renderWithQueryCache(
      "/api/v1/server-health?window=24h",
      buildHealthFixture({
        windmillRaining: true,
        windmillThundering: false,
        moonPhase: 0,
      }),
      <ServerHealthView window="24h" onWindowChange={vi.fn()} />,
    );
    expect(rainingHtml).toContain("Server Health &amp; Telemetry");
    expect(rainingHtml).toContain("Raining — Altar Active");
    expect(rainingHtml).toContain("altar-badge-active");
    expect(rainingHtml).toContain("Full Moon");
    expect(rainingHtml).toContain("12:00 PM");
    expect(rainingHtml).toContain("Hearthland (Spawn)");
    expect(rainingHtml).toContain("TPS &amp; MSPT (24 Hours)");
    expect(rainingHtml).toContain("Chunks, Entities &amp; Heap (24 Hours)");
    expect(rainingHtml).toContain("3 timeouts across 1 player");
    expect(rainingHtml).toContain("3 timeouts across 1 player, inspect sample");
    expect(rainingHtml).toContain("Period ending (PT) · oldest first");
    expect(rainingHtml).toContain("2700 ms");
    expect(rainingHtml).toContain("Ping coverage");

    const stormHtml = renderWithQueryCache(
      "/api/v1/server-health?window=24h",
      buildHealthFixture({
        windmillRaining: true,
        windmillThundering: true,
        moonPhase: 4,
      }),
      <ServerHealthView window="24h" onWindowChange={vi.fn()} />,
    );
    expect(stormHtml).toContain("Thunderstorm — Altar Active");
    expect(stormHtml).toContain("New Moon");

    const clearHtml = renderWithQueryCache(
      "/api/v1/server-health?window=24h",
      buildHealthFixture({
        windmillRaining: false,
        windmillThundering: false,
        moonPhase: 2,
      }),
      <ServerHealthView window="24h" onWindowChange={vi.fn()} />,
    );
    expect(clearHtml).toContain("altar-badge-clear");
    expect(clearHtml).toContain("Last Quarter");
  });

  test("ServerHealthView renders an answer that leaves out who is where", () => {
    const full = buildHealthFixture({
      windmillRaining: false,
      windmillThundering: false,
      moonPhase: 2,
    });
    if (full.latest === null) throw new Error("fixture has no reading");
    const {
      activeRwfMatches: _rwf,
      activeArenaRuns: _arena,
      ...latest
    } = full.latest;
    const html = renderWithQueryCache(
      "/api/v1/server-health?window=24h",
      {
        ...full,
        latest: { ...latest, worlds: [] },
      },
      <ServerHealthView window="24h" onWindowChange={vi.fn()} />,
    );
    expect(html).toContain("Active Bots");
    expect(html).not.toContain("RWF match");
    expect(html).not.toContain("arena run");
    expect(html).not.toContain("Loaded Chunks &amp; Entities");
    expect(html).not.toContain("Live Per-World Telemetry");
    expect(html).not.toContain("NaN");
  });
});
