import { riotClient } from "#src/league/api/api.ts";
import type { RiotPriority } from "#src/league/api/client/rate-budget-scope.ts";
import {
  type Region,
  type RiotMatchId,
  type RawMatch,
  type RawTimeline,
  RawMatchSchema,
  RawTimelineSchema,
  type PlatformRoute,
  platformToRegionalRoute,
  hasRiotCustomGameType,
  missingExpectedMatchFields,
} from "@scout-for-lol/data";
import {
  callRiotOrThrow,
  callRiotOrUndefined,
  callRiotOrUndefinedOn404,
  type CallRiotConfig,
} from "#src/league/api/riot-call.ts";
import { createLogger } from "#src/logger.ts";
import {
  riotApiErrorsTotal,
  riotCustomMatchMissingFieldsTotal,
} from "#src/metrics/index.ts";
import { saveFailedPayloadToS3 } from "#src/storage/s3-helpers.ts";

const logger = createLogger("match-data-fetcher");

export type RiotFetchOptions = {
  /**
   * Statuses the caller treats as Riot's definitive answer: counted and
   * rethrown, never reported to Bugsink.
   */
  expectedAbsenceStatuses?: readonly number[];
  /** Post-match processing of tracked players is the realtime default. */
  priority?: RiotPriority;
};

/**
 * Fetch match data from Riot API
 *
 * Validates the response against our schema to ensure type safety and catch API changes.
 *
 * Takes either spelling of the route because the only thing it does with the
 * value is hand it to `platformToRegionalRoute`, which parses which one it was
 * given. A caller holding a match id already knows the platform — it is the
 * id's own prefix — and should pass that rather than finding an account whose
 * region maps to it. The region spelling is strictly narrower: `ME1` is a
 * platform no `Region` maps to, so a region-derived route cannot express a
 * match played on it at all.
 */
export async function fetchMatchData(
  matchId: RiotMatchId,
  route: PlatformRoute | Region,
  failureMode:
    | "return_undefined"
    | "return_undefined_on_404" = "return_undefined",
  options: RiotFetchOptions = {},
): Promise<RawMatch | undefined> {
  const regionalRoute = platformToRegionalRoute(route);
  const config: CallRiotConfig<RawMatch> = {
    source: "match-data",
    schema: RawMatchSchema,
    schemaLabel: "match",
    context: { matchId, region: route },
    onValidationFailure: {
      kind: "save-to-s3",
      assetType: "match",
      id: matchId,
    },
    bugsink: true,
    expectedAbsenceStatuses: options.expectedAbsenceStatuses ?? [],
  };
  const fetch = () =>
    riotClient.match.get(matchId, regionalRoute, {
      priority: options.priority ?? "realtime",
    });
  const match =
    failureMode === "return_undefined_on_404"
      ? await callRiotOrUndefinedOn404(config, fetch)
      : await callRiotOrUndefined(config, fetch);
  if (match === undefined) {
    return undefined;
  }

  const missing = missingExpectedMatchFields(match);
  if (missing.length === 0) {
    return match;
  }

  if (hasRiotCustomGameType(match)) {
    // Tolerated: Riot omits mission progress, ranked progression, and the
    // tournament code for lobbies that have no such concept. Counted so the
    // tolerance is measurable rather than invisible.
    logger.warn(
      `[match-data] ⚠️ Custom game ${matchId} omits ${missing.join(", ")}; proceeding`,
    );
    for (const field of missing) {
      riotCustomMatchMissingFieldsTotal.inc({ field });
    }
    return match;
  }

  // A matchmade payload missing these is a genuine problem, and gets exactly
  // the treatment it got before the fields became optional: logged, counted as
  // a validation failure, persisted for debugging, and skipped. Making the
  // fields optional must not weaken matchmade games by one bit.
  logger.error(
    `[match-data] ❌ Matchmade game ${matchId} is missing ${missing.join(", ")}`,
  );
  riotApiErrorsTotal.inc({ source: "match-data", http_status: "validation" });
  await saveFailedPayloadToS3({
    matchId,
    assetType: "match",
    rawPayload: match,
    validationError: {
      issues: missing.map((path) => ({
        path: path.split("."),
        message: "Required field absent from a matchmade payload",
        code: "invalid_type",
      })),
    },
  });
  if (failureMode === "return_undefined_on_404") {
    throw new Error(
      `Matchmade game ${matchId} is missing required fields: ${missing.join(", ")}`,
    );
  }
  return undefined;
}

/**
 * Fetch match timeline data from Riot API
 *
 * The timeline provides frame-by-frame game data including:
 * - Participant stats evolution (gold, XP, position)
 * - Game events (kills, item purchases, objectives, etc.)
 *
 * Validates the response against our schema to ensure type safety and catch API changes.
 */
export async function fetchMatchTimeline(
  matchId: RiotMatchId,
  playerRegion: Region | PlatformRoute,
  failureMode:
    | "return_undefined"
    | "return_undefined_on_404"
    | "throw" = "return_undefined",
  options: RiotFetchOptions = {},
): Promise<RawTimeline | undefined> {
  const regionalRoute = platformToRegionalRoute(playerRegion);
  const config: CallRiotConfig<RawTimeline> = {
    source: "match-timeline",
    schema: RawTimelineSchema,
    schemaLabel: "timeline",
    context: { matchId, region: playerRegion },
    onValidationFailure: {
      kind: "save-to-s3",
      assetType: "timeline",
      id: matchId,
    },
    bugsink: true,
    expectedAbsenceStatuses: options.expectedAbsenceStatuses ?? [],
  };
  const fetch = () =>
    riotClient.match.timeline(matchId, regionalRoute, {
      priority: options.priority ?? "realtime",
    });
  switch (failureMode) {
    case "throw":
      return await callRiotOrThrow(config, fetch);
    case "return_undefined_on_404":
      return await callRiotOrUndefinedOn404(config, fetch);
    case "return_undefined":
      return await callRiotOrUndefined(config, fetch);
  }
}
