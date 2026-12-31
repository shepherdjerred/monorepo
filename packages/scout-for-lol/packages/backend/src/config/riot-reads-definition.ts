import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";

/** Accounts the finished-games pass asks Riot about each minute (AI-2874). */
export const DEFAULT_FINISHED_GAMES_CHECKS_PER_MINUTE = 50;

/** The first step of the plan's budget ladder: 1k matches a day, on beta. */
export const DEFAULT_PARTICIPANT_CRAWL_DAILY_MATCH_BUDGET = 1000;

/**
 * The crawl's share of every Riot window before the ramp: a quarter, the
 * ceiling it had as a fixed constant. The ramp is 0.25, 0.5, 0.85; the ledger
 * clamps anything above 0.85.
 */
export const DEFAULT_PARTICIPANT_CRAWL_UTILISATION_TARGET = 0.25;

/**
 * How much Scout asks of Riot: the finished-games pass and the participant
 * crawl. Spread into `dynamic.ts`, which owns the snapshot they are read from.
 */
export const RIOT_READS_DEFINITION = {
  finishedGamesChecksPerMinute: {
    schema: flagValueSchema("scout-finished-games-checks-per-minute"),
    sources: ["flag", "default"],
    default: DEFAULT_FINISHED_GAMES_CHECKS_PER_MINUTE,
    names: { flag: "scout-finished-games-checks-per-minute" },
  },
  /** Matches the participant crawl may store per UTC day. */
  participantCrawlDailyMatchBudget: {
    schema: flagValueSchema("scout-participant-crawl-daily-match-budget"),
    sources: ["flag", "default"],
    default: DEFAULT_PARTICIPANT_CRAWL_DAILY_MATCH_BUDGET,
    names: { flag: "scout-participant-crawl-daily-match-budget" },
  },
  /**
   * The Riot utilisation the crawl fills each window up to, tracked traffic
   * included: the crawl takes what tracked traffic leaves of it. Read on every
   * Riot admission in every pod.
   */
  participantCrawlUtilisationTarget: {
    schema: flagValueSchema("scout-participant-crawl-utilisation-target"),
    sources: ["flag", "default"],
    default: DEFAULT_PARTICIPANT_CRAWL_UTILISATION_TARGET,
    names: { flag: "scout-participant-crawl-utilisation-target" },
  },
} as const;

export const RIOT_READS_FLAG_KINDS = {
  finishedGamesChecksPerMinute: flagValueKind(
    "scout-finished-games-checks-per-minute",
  ),
  participantCrawlDailyMatchBudget: flagValueKind(
    "scout-participant-crawl-daily-match-budget",
  ),
  participantCrawlUtilisationTarget: flagValueKind(
    "scout-participant-crawl-utilisation-target",
  ),
};

/** What the snapshot holds before its first refresh. */
export const RIOT_READS_SEED = {
  finishedGamesChecksPerMinute: DEFAULT_FINISHED_GAMES_CHECKS_PER_MINUTE,
  participantCrawlDailyMatchBudget:
    DEFAULT_PARTICIPANT_CRAWL_DAILY_MATCH_BUDGET,
  participantCrawlUtilisationTarget:
    DEFAULT_PARTICIPANT_CRAWL_UTILISATION_TARGET,
};
