import type { RiotMatchId } from "@scout-for-lol/data";
import { PlatformRouteSchema } from "@scout-for-lol/domain/identity/routes.ts";
import {
  CRAWL_SEED_OBSERVATIONS_PER_TICK,
  crawlLookbackStart,
} from "./crawl-config.ts";
import {
  crawlPlayerPuuids,
  parseCrawlMatchEnvelope,
  type CrawlMatchEnvelope,
} from "./crawl-records.ts";
import type {
  CrawlObjectStore,
  CrawlStore,
  NewFrontierPlayer,
} from "./crawl-store.ts";

/** The platform a Riot match id was played on: `NA1_123` is `NA1`. */
export function platformOfMatchId(matchId: RiotMatchId): string {
  const [platform] = matchId.split("_");
  return PlatformRouteSchema.parse(platform);
}

function parseTrackedMatch(
  observation: { riotMatchId: RiotMatchId; matchObjectKey: string },
  text: string,
): CrawlMatchEnvelope {
  try {
    return parseCrawlMatchEnvelope(JSON.parse(text));
  } catch (error) {
    throw new Error(
      `Tracked match ${observation.riotMatchId} (${observation.matchObjectKey}) breaks the crawl envelope contract`,
      { cause: error },
    );
  }
}

/**
 * Seed the frontier from the participants of tracked matches processed since
 * the last pass. A tracked match is a `MatchObservation` with a stored raw
 * match object; its players (never its bots) enter at depth 0. Only matches
 * inside the 28-day lookback seed, and the cursor advances past every
 * observation read. A match object that breaks the envelope contract throws
 * before the cursor moves, so the tick fails loudly and names the match
 * instead of skipping corrupt data.
 */
export async function seedFromTrackedMatches(
  deps: { store: CrawlStore; objects: CrawlObjectStore },
  now: Date,
): Promise<{ observations: number; admitted: number; erased: number }> {
  const cursor = await deps.store.seedCursor(now);
  const observations = await deps.store.observationsAfter(
    cursor,
    crawlLookbackStart(now),
    CRAWL_SEED_OBSERVATIONS_PER_TICK,
  );
  const players: NewFrontierPlayer[] = [];
  for (const observation of observations) {
    const envelope = parseTrackedMatch(
      observation,
      await deps.objects.readText(observation.matchObjectKey),
    );
    const platformRoute = platformOfMatchId(observation.riotMatchId);
    for (const puuid of crawlPlayerPuuids(envelope)) {
      players.push({
        puuid,
        platformRoute,
        depth: 0,
        seedMatchId: observation.riotMatchId,
      });
    }
  }
  const { admitted, erased } = await deps.store.admit(players, now);
  const last = observations.at(-1);
  if (last !== undefined) {
    await deps.store.advanceSeedCursor({
      observedAt: last.observedAt,
      matchId: last.riotMatchId,
    });
  }
  return { observations: observations.length, admitted, erased };
}
