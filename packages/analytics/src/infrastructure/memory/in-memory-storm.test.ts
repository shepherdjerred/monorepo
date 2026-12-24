import { describe, expect, it } from "vitest";
import { makeFixtureEvent } from "./fixture-web-events.ts";
import { createInMemoryStore, type StoredEvent } from "./in-memory-store.ts";
import { inMemoryStormStats } from "./in-memory-storm.ts";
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
});
