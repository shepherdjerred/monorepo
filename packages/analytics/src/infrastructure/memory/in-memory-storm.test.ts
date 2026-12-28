import { describe, expect, it } from "vitest";
import {
  makeFixtureEvent,
  stormOwnerAndHumanSessions,
} from "./fixture-web-events.ts";
import { createInMemoryStore, type StoredEvent } from "./in-memory-store.ts";
import { inMemoryStormStats } from "./in-memory-storm.ts";
import { createInMemoryAnalyticsRepository } from "./in-memory-repository.ts";
import { STORM_OWNER_PLAYER_UUID } from "#infrastructure/storm-exclusions.ts";

const NOW = new Date("2026-11-22T20:00:00Z");
const FIRST_SEEN = new Date("2026-11-22T18:00:00Z");

function stormEvent(
  overrides: Parameters<typeof makeFixtureEvent>[0],
): StoredEvent {
  return { ...makeFixtureEvent(overrides), receivedAt: NOW };
}

describe("inMemoryStormStats shared owner exclusion (SJ-301)", () => {
  it("excludes XiguaJerred (real and virtual-presence account) from growth, playtime, sessions, and features", () => {
    const store = createInMemoryStore();
    const human = "the-storm:prod:player:11111111-1111-4111-8111-111111111111";
    const owner = `the-storm:prod:player:${STORM_OWNER_PLAYER_UUID}`;
    const props = { first_seen_at: FIRST_SEEN.toISOString() };

    for (const [distinctId, sessionId, connectedMs] of [
      [human, "human-session", 1_800_000],
      [owner, "owner-session", 36_000_000],
    ] as const) {
      store.events.push(
        stormEvent({
          occurredAt: FIRST_SEEN,
          siteKey: "ts-mc",
          source: "minecraft",
          event: "storm_session_started",
          distinctId,
          sessionId,
          properties: props,
        }),
        stormEvent({
          occurredAt: new Date(FIRST_SEEN.getTime() + 900_000),
          siteKey: "ts-mc",
          source: "minecraft",
          event: "storm_playtime_recorded",
          distinctId,
          sessionId,
          properties: {
            ...props,
            mode: "survival",
            connected_ms: connectedMs,
            active_ms: connectedMs,
          },
        }),
        stormEvent({
          occurredAt: new Date(FIRST_SEEN.getTime() + 1_800_000),
          siteKey: "ts-mc",
          source: "minecraft",
          event: "storm_session_ended",
          distinctId,
          sessionId,
          properties: {
            ...props,
            connected_ms: connectedMs,
            active_ms: connectedMs,
          },
        }),
        stormEvent({
          occurredAt: new Date(FIRST_SEEN.getTime() + 2_000_000),
          siteKey: "ts-mc",
          source: "minecraft",
          event: "storm_feature_interacted",
          distinctId,
          sessionId,
          properties: { ...props, feature: "arena", action: "match_completed" },
        }),
      );
    }

    const stats = inMemoryStormStats(store, 30, "prod", NOW);
    expect(stats.activePlayers).toEqual({
      dailyPlayers: 1,
      weeklyPlayers: 1,
      monthlyPlayers: 1,
    });
    expect(stats.dailyNewReturning).toEqual([
      { day: "2026-11-22", newPlayers: 1, returningPlayers: 0 },
    ]);
    // Only the human's 0.5h counts; the owner's 10h does not.
    expect(stats.dailyPlaytime).toEqual([
      { day: "2026-11-22", connectedHours: 0.5, activeHours: 0.5 },
    ]);
    expect(stats.playtimeByMode).toEqual([
      {
        mode: "survival",
        connectedHours: 0.5,
        activeHours: 0.5,
        uniquePlayers: 1,
      },
    ]);
    expect(stats.completedSessions.sessions).toBe(1);
    expect(stats.firstSessions.completedFirstSessions).toBe(1);
    expect(stats.features).toEqual([
      {
        feature: "arena",
        action: "match_completed",
        interactions: 1,
        uniquePlayers: 1,
      },
    ]);
  });

  it("matches the owner suffix in any stage prefix", () => {
    const store = createInMemoryStore();
    store.events.push(
      stormEvent({
        occurredAt: FIRST_SEEN,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_ended",
        distinctId: `the-storm:beta:player:${STORM_OWNER_PLAYER_UUID}`,
        sessionId: "owner-beta-session",
        properties: { connected_ms: 60_000, active_ms: 60_000 },
      }),
    );
    const stats = inMemoryStormStats(store, 30, "prod", NOW);
    expect(stats.activePlayers.dailyPlayers).toBe(0);
    expect(stats.completedSessions.sessions).toBe(0);
  });

  it("excludes the owner from the dashboard retention tile and the ops player funnel", async () => {
    const repo = createInMemoryAnalyticsRepository();
    await repo.ingestEvents(
      stormOwnerAndHumanSessions(new Date("2026-11-03T20:00:00Z"), NOW),
      [],
    );

    const dash = await repo.getDashboard(
      { id: "storm-product", days: 30, stage: "prod" },
      NOW,
    );
    const tile = dash.tiles.find((t) => t.id === "retention");
    expect(tile?.kind === "retention" && tile.data.cohorts).toMatchObject([
      { cohortStart: "2026-11-02", cohortSize: 1 },
    ]);

    const facet = await repo.getOpsFacet(undefined, NOW);
    const funnel = facet.funnels.find((f) => f.id === "storm");
    expect(
      funnel?.steps.find((s) => s.label === "Session Started")?.count7d,
    ).toBe(1);
  });
});

function mcEvent(
  event: string,
  distinctId: string,
  options: {
    readonly offsetMs?: number;
    readonly stage?: string;
    readonly occurredAt?: Date;
    readonly properties?: Record<string, string | number | boolean>;
  } = {},
) {
  return makeFixtureEvent({
    occurredAt:
      options.occurredAt ??
      new Date(FIRST_SEEN.getTime() + (options.offsetMs ?? 0)),
    siteKey: "ts-mc",
    source: "minecraft",
    stage: options.stage ?? "prod",
    event,
    distinctId,
    properties: options.properties ?? {},
  });
}

function buildVoiceAdoptionFixtureEvents() {
  const alice = "the-storm:prod:player:11111111-1111-4111-8111-111111111111";
  const bob = "the-storm:prod:player:22222222-2222-4222-8222-222222222222";
  const carol = "the-storm:prod:player:33333333-3333-4333-8333-333333333333";
  const dave = "the-storm:prod:player:44444444-4444-4444-8444-444444444444";
  const owner = `the-storm:prod:player:${STORM_OWNER_PLAYER_UUID}`;
  const firstSeenProps = { first_seen_at: FIRST_SEEN.toISOString() };

  return [
    ...[alice, bob, carol, dave, owner].map((id, i) =>
      mcEvent("storm_session_started", id, {
        offsetMs: i * 1000,
        properties: firstSeenProps,
      }),
    ),
    // Alice: two sessions (3600s connected total, 300s speaking), creates one group.
    mcEvent("storm_voice_connected", alice, {
      offsetMs: 10_000,
      properties: { mode: "survival" },
    }),
    mcEvent("storm_voice_session_ended", alice, {
      offsetMs: 1_810_000,
      properties: {
        mode: "survival",
        connected_seconds: 1800,
        spoke: true,
        speaking_seconds: 180,
        used_group: true,
      },
    }),
    mcEvent("storm_voice_connected", alice, {
      offsetMs: 2_000_000,
      properties: { mode: "survival" },
    }),
    mcEvent("storm_voice_session_ended", alice, {
      offsetMs: 3_800_000,
      properties: {
        mode: "survival",
        connected_seconds: 1800,
        spoke: true,
        speaking_seconds: 120,
        used_group: false,
      },
    }),
    mcEvent("storm_voice_group_created", alice, {
      offsetMs: 20_000,
      properties: {
        mode: "survival",
        group_type: "normal",
        has_password: false,
      },
    }),
    // Bob: listens without speaking (1800s connected), joins two groups.
    mcEvent("storm_voice_connected", bob, {
      offsetMs: 30_000,
      properties: { mode: "survival" },
    }),
    mcEvent("storm_voice_session_ended", bob, {
      offsetMs: 1_830_000,
      properties: {
        mode: "survival",
        connected_seconds: 1800,
        spoke: false,
        speaking_seconds: 0,
        used_group: true,
      },
    }),
    mcEvent("storm_voice_group_joined", bob, {
      offsetMs: 40_000,
      properties: {
        mode: "survival",
        group_type: "normal",
        has_password: false,
      },
    }),
    mcEvent("storm_voice_group_joined", bob, {
      offsetMs: 50_000,
      properties: {
        mode: "survival",
        group_type: "isolated",
        has_password: true,
      },
    }),
    // Owner voice activity must be excluded from every voice metric.
    mcEvent("storm_voice_connected", owner, {
      offsetMs: 60_000,
      properties: { mode: "survival" },
    }),
    mcEvent("storm_voice_session_ended", owner, {
      offsetMs: 600_000,
      properties: {
        mode: "survival",
        connected_seconds: 7200,
        spoke: true,
        speaking_seconds: 1200,
        used_group: true,
      },
    }),
    mcEvent("storm_voice_group_created", owner, {
      offsetMs: 65_000,
      properties: {
        mode: "survival",
        group_type: "open",
        has_password: false,
      },
    }),
    mcEvent("storm_voice_group_joined", owner, {
      offsetMs: 70_000,
      properties: {
        mode: "survival",
        group_type: "open",
        has_password: false,
      },
    }),
    // Beta stage and out-of-window voice events must be ignored.
    mcEvent("storm_voice_connected", carol, {
      offsetMs: 75_000,
      stage: "beta",
      properties: { mode: "survival" },
    }),
    mcEvent("storm_voice_session_ended", dave, {
      occurredAt: new Date(NOW.getTime() - 45 * 86_400_000),
      properties: {
        mode: "survival",
        connected_seconds: 3600,
        spoke: true,
        speaking_seconds: 600,
        used_group: false,
      },
    }),
  ];
}

describe("inMemoryStormStats voice chat adoption and usage", () => {
  it("computes adoption %, speaking players, hours/minutes, group counts, and excludes the owner", async () => {
    const repo = createInMemoryAnalyticsRepository();
    await repo.ingestEvents(buildVoiceAdoptionFixtureEvents(), []);

    const stats = await repo.getStormProductStats(30, "prod", NOW);
    // Voice events must not inflate playtime or completed session metrics.
    expect(stats.activePlayers).toEqual({
      dailyPlayers: 4,
      weeklyPlayers: 4,
      monthlyPlayers: 4,
    });
    expect(stats.dailyPlaytime).toEqual([]);
    expect(stats.completedSessions.sessions).toBe(0);
    expect(stats.voiceChat).toEqual({
      connectedPlayers: 2,
      adoptionPercent: 50,
      speakingPlayers: 1,
      connectedHours: 1.5,
      speakingMinutes: 5,
      groupsCreated: 1,
      groupsJoined: 2,
    });

    const dash = await repo.getDashboard(
      { id: "storm-product", days: 30, stage: "prod" },
      NOW,
    );
    const voiceTile = dash.tiles.find((t) => t.id === "voice_chat");
    expect(voiceTile).toEqual({
      id: "voice_chat",
      title: "Voice chat adoption and usage",
      description:
        "Optional Simple Voice Chat adoption (share of active players in the window), speaking time, and group usage.",
      kind: "stat",
      items: [
        { label: "Voice Players", value: 2 },
        { label: "Adoption %", value: 50, unit: "%" },
        { label: "Speaking Players", value: 1 },
        { label: "Connected Hours", value: 1.5, unit: "hr" },
        { label: "Speaking Minutes", value: 5, unit: "min" },
        { label: "Groups Created", value: 1 },
        { label: "Groups Joined", value: 2 },
      ],
    });
  });

  it("returns zero adoption when no active players are in the window and uses the full window denominator", () => {
    const store = createInMemoryStore();
    expect(inMemoryStormStats(store, 30, "prod", NOW).voiceChat).toEqual({
      connectedPlayers: 0,
      adoptionPercent: 0,
      speakingPlayers: 0,
      connectedHours: 0,
      speakingMinutes: 0,
      groupsCreated: 0,
      groupsJoined: 0,
    });

    const sixtyDaysAgo = new Date(NOW.getTime() - 60 * 86_400_000);
    store.events.push(
      stormEvent({
        occurredAt: sixtyDaysAgo,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_started",
        distinctId: "the-storm:prod:player:aaaa",
      }),
      stormEvent({
        occurredAt: sixtyDaysAgo,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_started",
        distinctId: "the-storm:prod:player:bbbb",
      }),
      stormEvent({
        occurredAt: FIRST_SEEN,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_session_started",
        distinctId: "the-storm:prod:player:cccc",
      }),
      stormEvent({
        occurredAt: sixtyDaysAgo,
        siteKey: "ts-mc",
        source: "minecraft",
        event: "storm_voice_connected",
        distinctId: "the-storm:prod:player:aaaa",
        properties: { mode: "survival" },
      }),
    );

    const stats90 = inMemoryStormStats(store, 90, "prod", NOW);
    expect(stats90.activePlayers.monthlyPlayers).toBe(1);
    expect(stats90.voiceChat.connectedPlayers).toBe(1);
    expect(stats90.voiceChat.adoptionPercent).toBeCloseTo(100 / 3, 5);
  });
});
