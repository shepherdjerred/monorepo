import { z } from "zod";
import {
  BoundedNameSchema,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlayerUuidSchema,
  UuidSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { ArenaRunModeSchema } from "@shepherdjerred/storm-stats/shared/ingest-domain-schemas.ts";

/** What one player bought in a run. Talents are the class choices. */
export const SurvivalUpgradesSchema = z.strictObject({
  augments: NonNegIntSchema,
  nodes: NonNegIntSchema,
  boons: NonNegIntSchema,
  talents: NonNegIntSchema,
});

/**
 * One player's part in a Settlement or Rustworks run. Emeralds are shared, so a
 * player can spend more than they earned. Districts are a count here: the run
 * says which ones opened, never who opened them.
 */
export const SurvivalRunPlayerSchema = z.strictObject({
  roundReached: NonNegIntSchema,
  emeraldsSpent: z.partialRecord(
    z.enum([
      "districts",
      "nodes",
      "boons",
      "totems",
      "food",
      "boxes",
      "repairs",
      "enchants",
      "augments",
      "crafting",
    ]),
    z.number().int().positive(),
  ),
  districtsOpened: NonNegIntSchema,
  boxPulls: NonNegIntSchema,
  upgrades: SurvivalUpgradesSchema,
  /** Deaths by cause, `unknown` when the game didn't see one. Never a place. */
  deathCauses: z.record(
    z.string().regex(/^[a-z0-9][a-z0-9_:.-]{0,79}$/u),
    z.number().int().positive(),
  ),
});

export const ArenaRunPlayerSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
  arenaClass: z.string().min(1).max(64).nullable(),
  kills: NonNegIntSchema,
  deaths: NonNegIntSchema,
  crystalsEarned: NonNegIntSchema,
  vaultsClaimed: NonNegIntSchema,
  survivalXp: NonNegIntSchema,
  /** Emeralds from bounties in a survival run. Absent when not recorded. */
  emeraldsEarned: NonNegIntSchema.optional(),
  survival: SurvivalRunPlayerSchema.optional(),
});

/**
 * How a survival run ended and the districts opened, in order. The round it
 * ended in is `wavesCleared`; survival runs are never won.
 */
export const SurvivalRunSchema = z.strictObject({
  ending: z.enum(["fallen", "left"]),
  districtsOpened: z.array(z.string().min(1).max(80)).max(64),
});

function sum(counts: Readonly<Record<string, number>>): number {
  return Object.values(counts).reduce((total, count) => total + count, 0);
}

/** `runId` is the run's own id: a run sent again replaces itself. */
export const ArenaRunCompletedEventSchema = z
  .strictObject({
    type: z.literal("arena_run_completed"),
    eventId: UuidSchema,
    occurredAt: IsoTimestampSchema,
    runId: z.string().min(1).max(128),
    arenaId: z.string().min(1).max(80),
    mode: ArenaRunModeSchema,
    startedAt: IsoTimestampSchema,
    endedAt: IsoTimestampSchema,
    wavesCleared: NonNegIntSchema,
    victory: z.boolean(),
    ominousTier: NonNegIntSchema,
    players: z.array(ArenaRunPlayerSchema).max(64),
    survival: SurvivalRunSchema.optional(),
  })
  .refine(
    (run) =>
      (run.mode === "survival" && !run.victory) ||
      (run.survival === undefined &&
        run.players.every((player) => player.survival === undefined)),
    "Only a survival run that wasn't won has survival details",
  )
  .refine(
    (run) =>
      run.players.every(
        ({ deaths, survival }) =>
          survival === undefined || sum(survival.deathCauses) === deaths,
      ),
    "Causes of death must add up to deaths",
  );
