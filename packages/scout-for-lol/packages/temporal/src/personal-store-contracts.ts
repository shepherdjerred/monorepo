import { z } from "zod";
import { ScoutStageSchema, type ScoutStage } from "./contracts.ts";

/**
 * The work on the store of games people saved for themselves: add new games
 * to it, build it from nothing, delete what no list holds any more, and count
 * what should never exist.
 */
export const ScoutPersonalStoreJobKindSchema = z.enum([
  "fold",
  "rebuild",
  "sweep",
  "check",
]);
export type ScoutPersonalStoreJobKind = z.infer<
  typeof ScoutPersonalStoreJobKindSchema
>;

export const ScoutPersonalStoreInputSchema = z.strictObject({
  stage: ScoutStageSchema,
  kind: ScoutPersonalStoreJobKindSchema,
});
export type ScoutPersonalStoreInput = z.infer<
  typeof ScoutPersonalStoreInputSchema
>;

export const SCOUT_PERSONAL_STORE_WORKFLOW = "scoutPersonalStoreWorkflow";

/**
 * Dedicated queue for the store of people's own saved games. The process that
 * serves `lake` serves it, because both stores are built under one lock that
 * works inside a process. It isn't `lake` itself, whose single place a waiting
 * personal build would take from the main one.
 */
export function scoutPersonalStoreTaskQueue(stage: ScoutStage): string {
  return `scout-${stage}-personal-store`;
}

/**
 * How long a stopping worker leaves a job alone, and when it gives up on one
 * that ignores the stop. Much shorter than the other workers' 20 and 25
 * seconds, so this job never decides how long a deploy or a reconnect takes.
 * Every job can stop anywhere and start again later.
 */
export const SCOUT_PERSONAL_STORE_STOP = {
  shutdownGraceTime: 1000,
  shutdownForceTime: 5000,
} as const;
