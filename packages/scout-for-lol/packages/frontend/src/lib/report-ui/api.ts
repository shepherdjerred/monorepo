import type { RiotMatchId } from "@scout-for-lol/data";
import { z } from "zod";

const RIOT_API_BASE = "https://americas.api.riotgames.com";

// Riot API response schema
const RiotMatchResponseSchema = z.object({
  metadata: z.object({
    data_version: z.string(),
    match_id: z.string(),
    participants: z.array(z.string()),
  }),
  info: z.object({
    game_duration: z.number(),
    game_mode: z.string(),
    match_creation: z.number(),
    match_id: z.string(),
    platform_id: z.string(),
    queue_id: z.number(),
    participants: z.array(
      z.object({
        assists: z.number(),
        championName: z.string(),
        deaths: z.number(),
        gold: z.number(),
        kills: z.number(),
        item0: z.number(),
        item1: z.number(),
        item2: z.number(),
        item3: z.number(),
        item4: z.number(),
        item5: z.number(),
        item6: z.number(),
        lane: z.string(),
        level: z.number(),
        puuid: z.string(),
        role: z.string(),
        summoner1Id: z.number(),
        summoner2Id: z.number(),
        teamId: z.number(),
        totalDamageDealtToChampions: z.number(),
        totalMinionsKilled: z.number(),
        visionScore: z.number(),
        win: z.boolean(),
      }),
    ),
  }),
});

export async function fetchMatchFromRiot(
  matchId: RiotMatchId,
  _region: string,
  apiToken: string,
  signal: AbortSignal,
): Promise<null> {
  const response = await fetch(
    `${RIOT_API_BASE}/lol/match/v5/matches/${encodeURIComponent(matchId)}`,
    { headers: { "X-Riot-Token": apiToken }, signal },
  );
  if (response.status === 404) {
    throw new Error("Match not found");
  }
  if (response.status === 429) {
    throw new Error("Rate limited by Riot API");
  }
  if (!response.ok) {
    throw new Error(`Riot API error: ${String(response.status)}`);
  }

  const data: unknown = await response.json();
  if (!RiotMatchResponseSchema.safeParse(data).success) {
    throw new Error("Invalid API response");
  }
  // The developer preview validates this response before a report parser exists.
  return null;
}
