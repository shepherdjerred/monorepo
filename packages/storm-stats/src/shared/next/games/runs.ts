/** What the Colosseum, Settlement and Rustworks sections read. */
import { z } from "zod";
import { LeaderboardPageSchema } from "@shepherdjerred/storm-stats/shared/minigames.ts";
import { PlayerSchema } from "@shepherdjerred/storm-stats/shared/next/games.ts";

const count = z.number().int().nonnegative();
const amount = z.number().nonnegative();

/** How often each class was played; empty until runs carry classes. */
const ClassPicksSchema = z.array(
  z.strictObject({ id: z.string(), picks: count }),
);
/** Kills and deaths over the runs that recorded a class. */
const FightersSchema = z.array(
  z.strictObject({
    player: PlayerSchema,
    runs: count,
    kills: count,
    deaths: count,
  }),
);
export type Fighter = z.infer<typeof FightersSchema>[number];

export const ColosseumSchema = z.strictObject({
  runs: count,
  wavesFought: count,
  timeMs: count,
  vaultsClaimed: count,
  record: z
    .strictObject({
      wave: count,
      endedAt: z.string(),
      partySize: count,
      won: z.boolean(),
      team: z.array(PlayerSchema),
    })
    .nullable(),
  bosses: z.array(
    z.strictObject({
      wave: count,
      name: z.string(),
      reached: count,
      beat: count,
    }),
  ),
  /** Runs that reached each wave, the first wave first. */
  stillGoing: z.array(count),
  /** Every run that took any time, shortest first. */
  paces: z.array(
    z.strictObject({ durationMs: count, wave: count, players: count }),
  ),
  beforeFirstBoss: count,
  teams: z.array(
    z.strictObject({ players: count, runs: count, averageWave: amount }),
  ),
  vaults: z.array(
    z.strictObject({ wave: count, crystals: count, runs: count }),
  ),
  players: z.strictObject({
    rows: z.array(
      z.strictObject({
        player: PlayerSchema,
        runs: count,
        bestWave: count,
        averageWave: amount,
        timeMs: count,
        lastRunAt: z.string(),
      }),
    ),
    page: LeaderboardPageSchema,
  }),
  classes: ClassPicksSchema,
  fighters: FightersSchema,
  latest: z.array(
    z.strictObject({
      runId: z.string(),
      endedAt: z.string(),
      wave: count,
      durationMs: count,
      partySize: count,
      won: z.boolean(),
    }),
  ),
});
export type Colosseum = z.infer<typeof ColosseumSchema>;

/**
 * What this arena's runs add up to. Spending and causes of death are totals
 * across runs, never one run's or one player's.
 */
const SurvivalTotalsSchema = z.strictObject({
  endings: z.strictObject({ fallen: count, left: count }),
  emeraldsSpent: z.array(z.strictObject({ on: z.string(), emeralds: count })),
  /** How many runs opened each district before any other. */
  openedFirst: z.array(z.strictObject({ district: z.string(), runs: count })),
  /** Null until enough runs record causes that none stands out. */
  deathCauses: z
    .array(z.strictObject({ cause: z.string(), deaths: count }))
    .nullable(),
});
export type SurvivalTotals = z.infer<typeof SurvivalTotalsSchema>;

export const SurvivalSchema = z.strictObject({
  runs: count,
  /** The newest runs: who played, the round reached and how it ended. */
  latest: z.array(
    z.strictObject({
      runId: z.string(),
      endedAt: z.iso.datetime({ offset: true }),
      /** Those who can be listed; `others` counts the rest. */
      team: z.array(PlayerSchema),
      others: count,
      round: count,
      /** Null for runs saved before endings were recorded. */
      ending: z.enum(["fallen", "left"]).nullable(),
    }),
  ),
  totals: SurvivalTotalsSchema,
  bestRounds: z.array(
    z.strictObject({ player: PlayerSchema, round: count, others: count }),
  ),
  /** Runs that ended on rounds 1 to 3, 4 to 6, 7 to 9, 10 to 12 and later. */
  endRounds: z.array(count).length(5),
  classes: ClassPicksSchema,
  fighters: FightersSchema,
  /** Both survival arenas together: the server doesn't split them. */
  progress: z.strictObject({
    rows: z.array(
      z.strictObject({
        player: PlayerSchema,
        runs: count,
        /** Null when the server has recorded no round. */
        bestRound: count.nullable(),
        xp: count,
      }),
    ),
    page: LeaderboardPageSchema,
  }),
});
export type Survival = z.infer<typeof SurvivalSchema>;
