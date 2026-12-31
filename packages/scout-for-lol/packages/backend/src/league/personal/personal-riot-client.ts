import {
  platformRouteToRegion,
  type LeaguePuuid,
  type PlatformRoute,
  type Region,
  type RegionalRoute,
  type RiotMatchId,
} from "@scout-for-lol/data";
import {
  RiotClient,
  type FetchFunction,
  type MatchListParams,
} from "#src/league/api/client/riot-client.ts";
import type {
  BudgetRefusal,
  RateLimitedRequestOptions,
} from "#src/league/api/client/rate-limiter.ts";
import type { RiotBudgetLedger } from "#src/league/api/client/rate-budget.ts";
import { toPersonalRiotError } from "./personal-riot-error.ts";

/**
 * Every read for a player's own saved games is the `personal` class, below
 * every server class. It is never retried, and is refused rather than held
 * when there is no room, so a pass stops and the next one carries on.
 */
const PERSONAL_REQUEST: RateLimitedRequestOptions = {
  priority: "personal",
  maxRetries: 0,
  retryUpstreamErrors: false,
  refuseOverBudget: true,
};

const PERSONAL_REQUEST_CONCURRENCY = 8;

export type PersonalRiotClientOptions = {
  apiKey: string;
  /** The process's shared ledger (`league/api/riot-budget-ledger.ts`). */
  ledger: RiotBudgetLedger;
  onBudgetRefusal?: ((refusal: BudgetRefusal) => void) | undefined;
  /** Tests only. */
  fetchFn?: FetchFunction | undefined;
};

/** Where an account plays; `unsupported` is a platform Scout has no region for. */
export type PersonalAccountRegion =
  | { kind: "supported"; region: Region }
  | { kind: "unsupported"; platform: PlatformRoute };

/** Each read rejects only with a `PersonalRiotError`. */
export type PersonalRiotApi = {
  matchIds: (
    puuid: LeaguePuuid,
    regionalRoute: RegionalRoute,
    params: MatchListParams,
  ) => Promise<RiotMatchId[]>;
  match: (
    matchId: RiotMatchId,
    regionalRoute: RegionalRoute,
  ) => Promise<unknown>;
  timeline: (
    matchId: RiotMatchId,
    regionalRoute: RegionalRoute,
  ) => Promise<unknown>;
  leagueEntries: (
    puuid: LeaguePuuid,
    platform: PlatformRoute,
  ) => Promise<unknown>;
  activeGame: (puuid: LeaguePuuid, platform: PlatformRoute) => Promise<unknown>;
  region: (puuid: LeaguePuuid) => Promise<PersonalAccountRegion>;
};

/**
 * The personal reads' own `RiotClient`: no retries, and no `onPayload`, which
 * would save every answer to the shared evidence table. Its limiter is apart
 * from the tracked client's, so it never takes a server's slot; the ledger is
 * shared, so the budget sees both.
 */
export function createPersonalRiotClient(
  options: PersonalRiotClientOptions,
): PersonalRiotApi {
  const client = new RiotClient({
    apiKey: options.apiKey,
    concurrency: PERSONAL_REQUEST_CONCURRENCY,
    maxRetries: 0,
    reservedRealtimeSlots: 0,
    ledger: options.ledger,
    onBudgetRefusal: options.onBudgetRefusal,
    ...(options.fetchFn === undefined ? {} : { fetchFn: options.fetchFn }),
  });
  return {
    matchIds: (puuid, route, params) =>
      safely(() => client.match.list(puuid, route, params, PERSONAL_REQUEST)),
    match: (matchId, route) =>
      safely(() => client.match.get(matchId, route, PERSONAL_REQUEST)),
    timeline: (matchId, route) =>
      safely(() => client.match.timeline(matchId, route, PERSONAL_REQUEST)),
    leagueEntries: (puuid, platform) =>
      safely(() => client.league.byPuuid(puuid, platform, PERSONAL_REQUEST)),
    activeGame: (puuid, platform) =>
      safely(() =>
        client.spectator.activeGame(puuid, platform, PERSONAL_REQUEST),
      ),
    region: (puuid) =>
      safely(async () => {
        const platform = await client.account.leaguePlatformByPuuid(
          puuid,
          "AMERICAS",
          PERSONAL_REQUEST,
        );
        const region = platformRouteToRegion(platform);
        return region === undefined
          ? { kind: "unsupported", platform }
          : { kind: "supported", region };
      }),
  };
}

async function safely<T>(read: () => Promise<T>): Promise<T> {
  try {
    return await read();
  } catch (error) {
    throw toPersonalRiotError(error);
  }
}
