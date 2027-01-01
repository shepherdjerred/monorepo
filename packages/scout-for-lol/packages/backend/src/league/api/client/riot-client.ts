import {
  type AccountRegionalRoute,
  type RegionalRoute,
  type PlatformRoute,
  type LeaguePuuid,
  type RiotMatchId,
  type RiotGameName,
  type RiotTagLine,
  type EpochSeconds,
  type RawAccount,
  RawAccountRegionSchema,
  RawAccountSchema,
  RawChampionMasteryListSchema,
  type RawChampionMastery,
  RiotMatchIdSchema,
  RawClashPlayerListSchema,
  RawClashTeamSchema,
  RawClashTournamentListSchema,
  type RawClashPlayerList,
  type RawClashTeam,
  type RawClashTournament,
} from "@scout-for-lol/data";
import { z } from "zod";
import { RiotPayloadCaptureError } from "./errors.ts";
import {
  RateLimiter,
  type RateLimitedRequestOptions,
  type RateLimiterOptions,
} from "./rate-limiter.ts";

export type MatchListParams = {
  count?: number | undefined;
  start?: number | undefined;
  startTime?: EpochSeconds | number | undefined;
  endTime?: EpochSeconds | number | undefined;
  queue?: number | undefined;
  type?: string | undefined;
};

export type FetchFunction = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const DEFAULT_REQUEST_TIMEOUT_MS = 15_000;

export type RiotClientOptions = RateLimiterOptions & {
  apiKey: string;
  fetchFn?: FetchFunction | undefined;
  requestTimeoutMs?: number | undefined;
  onPayload?:
    | ((response: { url: string; payload: unknown }) => Promise<void>)
    | undefined;
};

const MatchIdListSchema = z.array(RiotMatchIdSchema);

export class RiotClient {
  private readonly apiKey: string;
  private readonly rateLimiter: RateLimiter;
  private readonly fetchFn: FetchFunction;
  private readonly requestTimeoutMs: number;
  private readonly onPayload: RiotClientOptions["onPayload"];

  constructor(options: RiotClientOptions) {
    this.apiKey = options.apiKey;
    this.rateLimiter = new RateLimiter({
      concurrency: options.concurrency,
      maxRetries: options.maxRetries,
      reservedRealtimeSlots: options.reservedRealtimeSlots,
      budgetMode: options.budgetMode,
      ledger: options.ledger,
      onBudgetRefusal: options.onBudgetRefusal,
    });
    this.fetchFn = options.fetchFn ?? fetch;
    this.requestTimeoutMs =
      options.requestTimeoutMs ?? DEFAULT_REQUEST_TIMEOUT_MS;
    this.onPayload = options.onPayload;
  }

  private async fetchJson(
    url: string,
    requestOptions: RateLimitedRequestOptions = {},
  ): Promise<unknown> {
    const response = await this.rateLimiter.execute(
      url,
      () =>
        this.fetchFn(url, {
          headers: {
            "X-Riot-Token": this.apiKey,
            Accept: "application/json",
          },
          signal: AbortSignal.timeout(this.requestTimeoutMs),
        }),
      requestOptions,
    );
    const payload: unknown = await response.json();
    try {
      await this.onPayload?.({ url, payload });
    } catch (error) {
      throw new RiotPayloadCaptureError(error);
    }
    return payload;
  }

  public readonly account = {
    getByPuuid: async (
      puuid: LeaguePuuid,
      regionalRoute: AccountRegionalRoute | RegionalRoute = "AMERICAS",
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawAccount> => {
      const region = regionalRoute === "SEA" ? "ASIA" : regionalRoute;
      const url = `https://${region.toLowerCase()}.api.riotgames.com/riot/account/v1/accounts/by-puuid/${encodeURIComponent(puuid)}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawAccountSchema.parse(data);
    },

    getByRiotId: async (
      gameName: RiotGameName | string,
      tagLine: RiotTagLine | string,
      regionalRoute: AccountRegionalRoute | RegionalRoute = "AMERICAS",
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawAccount> => {
      const region = regionalRoute === "SEA" ? "ASIA" : regionalRoute;
      const url = `https://${region.toLowerCase()}.api.riotgames.com/riot/account/v1/accounts/by-riot-id/${encodeURIComponent(gameName)}/${encodeURIComponent(tagLine)}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawAccountSchema.parse(data);
    },

    /** The platform this account plays League on; any regional host answers. */
    leaguePlatformByPuuid: async (
      puuid: LeaguePuuid,
      regionalRoute: AccountRegionalRoute = "AMERICAS",
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<PlatformRoute> => {
      const url = `https://${regionalRoute.toLowerCase()}.api.riotgames.com/riot/account/v1/region/by-game/lol/by-puuid/${encodeURIComponent(puuid)}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawAccountRegionSchema.parse(data).region;
    },
  };

  public readonly match = {
    list: async (
      puuid: LeaguePuuid,
      regionalRoute: RegionalRoute,
      params: MatchListParams = {},
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RiotMatchId[]> => {
      const searchParams = new URLSearchParams();
      if (params.count !== undefined)
        searchParams.set("count", params.count.toString());
      if (params.start !== undefined)
        searchParams.set("start", params.start.toString());
      if (params.startTime !== undefined)
        searchParams.set("startTime", params.startTime.toString());
      if (params.endTime !== undefined)
        searchParams.set("endTime", params.endTime.toString());
      if (params.queue !== undefined)
        searchParams.set("queue", params.queue.toString());
      if (params.type !== undefined) searchParams.set("type", params.type);

      const qs = searchParams.toString();
      const queryString = qs.length > 0 ? `?${qs}` : "";
      const url = `https://${regionalRoute.toLowerCase()}.api.riotgames.com/lol/match/v5/matches/by-puuid/${encodeURIComponent(puuid)}/ids${queryString}`;
      const data = await this.fetchJson(url, requestOptions);
      return MatchIdListSchema.parse(data);
    },

    get: async (
      matchId: RiotMatchId,
      regionalRoute: RegionalRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<unknown> => {
      const url = `https://${regionalRoute.toLowerCase()}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(matchId)}`;
      return this.fetchJson(url, requestOptions);
    },

    timeline: async (
      matchId: RiotMatchId,
      regionalRoute: RegionalRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<unknown> => {
      const url = `https://${regionalRoute.toLowerCase()}.api.riotgames.com/lol/match/v5/matches/${encodeURIComponent(matchId)}/timeline`;
      return this.fetchJson(url, requestOptions);
    },
  };

  public readonly league = {
    byPuuid: async (
      puuid: LeaguePuuid,
      platform: PlatformRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<unknown> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/league/v4/entries/by-puuid/${encodeURIComponent(puuid)}`;
      return this.fetchJson(url, requestOptions);
    },
  };

  public readonly championMastery = {
    byPuuid: async (
      puuid: LeaguePuuid,
      platform: PlatformRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawChampionMastery[]> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/champion-mastery/v4/champion-masteries/by-puuid/${encodeURIComponent(puuid)}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawChampionMasteryListSchema.parse(data);
    },
    topByPuuid: async (
      puuid: LeaguePuuid,
      platform: PlatformRoute,
      count: number,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawChampionMastery[]> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/champion-mastery/v4/champion-masteries/by-puuid/${encodeURIComponent(puuid)}/top?count=${count.toString()}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawChampionMasteryListSchema.parse(data);
    },
  };

  public readonly spectator = {
    activeGame: async (
      puuid: LeaguePuuid,
      platform: PlatformRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<unknown> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/spectator/v5/active-games/by-summoner/${encodeURIComponent(puuid)}`;
      return this.fetchJson(url, requestOptions);
    },
  };

  public readonly clash = {
    tournaments: async (
      platform: PlatformRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawClashTournament[]> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/clash/v1/tournaments`;
      const data = await this.fetchJson(url, requestOptions);
      return RawClashTournamentListSchema.parse(data);
    },

    playersByPuuid: async (
      puuid: LeaguePuuid,
      platform: PlatformRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawClashPlayerList> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/clash/v1/players/by-puuid/${encodeURIComponent(puuid)}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawClashPlayerListSchema.parse(data);
    },

    teamById: async (
      teamId: string,
      platform: PlatformRoute,
      requestOptions: RateLimitedRequestOptions = {},
    ): Promise<RawClashTeam> => {
      const url = `https://${platform.toLowerCase()}.api.riotgames.com/lol/clash/v1/teams/${encodeURIComponent(teamId)}`;
      const data = await this.fetchJson(url, requestOptions);
      return RawClashTeamSchema.parse(data);
    },
  };
}
