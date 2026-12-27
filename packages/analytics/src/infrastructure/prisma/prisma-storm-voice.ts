import type { Pool } from "pg";
import { toNumber } from "./prisma-sql-helpers.ts";
import type { StormProductStats } from "#infrastructure/repository.ts";
import { STORM_OWNER_DISTINCT_ID_SQL } from "#infrastructure/storm-exclusions.ts";

export type VoiceChatRow = {
  connected_players: string;
  speaking_players: string;
  connected_hours: number | null;
  speaking_minutes: number | null;
  groups_created: string;
  groups_joined: string;
};

export async function queryStormVoiceChat(
  pool: Pool,
  start: Date,
  now: Date,
  stage: string,
): Promise<VoiceChatRow | undefined> {
  const res = await pool.query<VoiceChatRow>(
    `SELECT
       COUNT(DISTINCT "distinct_id") AS connected_players,
       COUNT(DISTINCT CASE
         WHEN "event" = 'storm_voice_session_ended'
           AND (
             "properties"->>'spoke' = 'true'
             OR COALESCE(NULLIF("properties"->>'speaking_seconds', '')::double precision, 0::double precision) > 0
           )
         THEN "distinct_id"
       END) AS speaking_players,
       COALESCE(
         SUM(
           CASE
             WHEN "event" = 'storm_voice_session_ended'
             THEN GREATEST(
               0::double precision,
               COALESCE(NULLIF("properties"->>'connected_seconds', '')::double precision, 0::double precision)
             )
             ELSE 0::double precision
           END
         ),
         0::double precision
       ) / 3600.0 AS connected_hours,
       COALESCE(
         SUM(
           CASE
             WHEN "event" = 'storm_voice_session_ended'
             THEN GREATEST(
               0::double precision,
               COALESCE(NULLIF("properties"->>'speaking_seconds', '')::double precision, 0::double precision)
             )
             ELSE 0::double precision
           END
         ),
         0::double precision
       ) / 60.0 AS speaking_minutes,
       COUNT(*) FILTER (WHERE "event" = 'storm_voice_group_created') AS groups_created,
       COUNT(*) FILTER (WHERE "event" = 'storm_voice_group_joined') AS groups_joined
     FROM "resolved_events"
     WHERE "occurred_at" >= $1 AND "occurred_at" <= $2
       AND "source" = 'minecraft'
       AND "site_key" = 'ts-mc'
       AND "stage" = $3
       AND "event" IN (
         'storm_voice_connected',
         'storm_voice_session_ended',
         'storm_voice_group_created',
         'storm_voice_group_joined'
       )
       AND ${STORM_OWNER_DISTINCT_ID_SQL}`,
    [start, now, stage],
  );
  return res.rows[0];
}

export function toVoiceChatStats(
  row: VoiceChatRow | undefined,
  windowActivePlayers: number,
): StormProductStats["voiceChat"] {
  const connectedPlayers = toNumber(row?.connected_players);
  const adoptionPercent =
    windowActivePlayers === 0
      ? 0
      : Math.min(100, (connectedPlayers / windowActivePlayers) * 100);
  return {
    connectedPlayers,
    adoptionPercent,
    speakingPlayers: toNumber(row?.speaking_players),
    connectedHours: toNumber(row?.connected_hours),
    speakingMinutes: toNumber(row?.speaking_minutes),
    groupsCreated: toNumber(row?.groups_created),
    groupsJoined: toNumber(row?.groups_joined),
  };
}
