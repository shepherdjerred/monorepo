import type { NormalizedEvent } from "#domain/normalize.ts";
import { HOUR_MS } from "#infrastructure/time-helpers.ts";
import { makeFixtureEvent } from "./fixture-web-events.ts";

export function buildStormRecentFixtureEvents(
  playerIndex: number,
  playerUuid: string,
  baseProps: Record<string, unknown>,
  now: Date,
): NormalizedEvent[] {
  return [
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - 2 * HOUR_MS),
      insertId: `fix_storm_recent_${String(playerIndex)}`,
      siteKey: "ts-mc",
      source: "minecraft",
      event: "storm_playtime_recorded",
      distinctId: playerUuid,
      sessionId: `storm_s3_${String(playerIndex)}`,
      properties: {
        ...baseProps,
        mode: "survival",
        connected_ms: 3_600_000,
        active_ms: 3_000_000,
      },
    }),
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - 2 * HOUR_MS + 60_000),
      insertId: `fix_storm_voice_conn_${String(playerIndex)}`,
      siteKey: "ts-mc",
      source: "minecraft",
      event: "storm_voice_connected",
      distinctId: playerUuid,
      sessionId: `storm_s3_${String(playerIndex)}`,
      properties: { mode: "survival" },
    }),
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - HOUR_MS),
      insertId: `fix_storm_voice_end_${String(playerIndex)}`,
      siteKey: "ts-mc",
      source: "minecraft",
      event: "storm_voice_session_ended",
      distinctId: playerUuid,
      sessionId: `storm_s3_${String(playerIndex)}`,
      properties: {
        mode: "survival",
        connected_seconds: 1800,
        spoke: playerIndex === 1,
        speaking_seconds: playerIndex === 1 ? 420 : 0,
        used_group: true,
      },
    }),
    makeFixtureEvent({
      occurredAt: new Date(now.getTime() - 2 * HOUR_MS + 120_000),
      insertId: `fix_storm_voice_group_${String(playerIndex)}`,
      siteKey: "ts-mc",
      source: "minecraft",
      event:
        playerIndex === 1
          ? "storm_voice_group_created"
          : "storm_voice_group_joined",
      distinctId: playerUuid,
      sessionId: `storm_s3_${String(playerIndex)}`,
      properties: {
        mode: "survival",
        group_type: "normal",
        has_password: false,
      },
    }),
  ];
}
