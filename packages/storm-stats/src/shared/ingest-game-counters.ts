import { z } from "zod";
import {
  INGEST_CONTRACT,
  IsoTimestampSchema,
  UuidSchema,
  WorldBucketSchema,
} from "./contract.ts";

const HOUR_MS = 3_600_000;

/**
 * The game server's fixed list of counters (`GameCounter` in The Storm's core)
 * owns the keys, so a new counter needs no contract change.
 */
export const GameCounterKeySchema = z
  .string()
  .regex(new RegExp(INGEST_CONTRACT.gameCounterKeyPattern, "u"));

/**
 * What was counted: a tower, a biome, a quest giver. The game sends only
 * subkeys it declared in code, and `other` for the rest. The pattern refuses
 * UUIDs and coordinates.
 */
export const GameCounterSubkeySchema = z
  .string()
  .max(INGEST_CONTRACT.maxGameCounterSubkeyLength)
  .regex(new RegExp(INGEST_CONTRACT.gameCounterSubkeyPattern, "u"));

export const GameCounterRowSchema = z.strictObject({
  key: GameCounterKeySchema,
  subkey: GameCounterSubkeySchema,
  world: WorldBucketSchema,
  count: z.number().int().positive(),
});
export type GameCounterRow = z.infer<typeof GameCounterRowSchema>;

export const GameCounterTrackedSchema = z.strictObject({
  key: GameCounterKeySchema,
  since: IsoTimestampSchema,
});

function rowKey(row: GameCounterRow): string {
  return `${row.key}\u0000${row.subkey}\u0000${row.world}`;
}

/**
 * New counts for one UTC hour. They add to counts already received for that
 * hour. `tracked` is empty while the game still has older counts to send.
 */
export const GameCountersEventSchema = z.strictObject({
  type: z.literal("game_counters"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  bucketStart: IsoTimestampSchema.refine(
    (value) => Date.parse(value) % HOUR_MS === 0,
    { message: "bucketStart must be the start of a UTC hour" },
  ),
  counts: z
    .array(GameCounterRowSchema)
    .max(INGEST_CONTRACT.maxGameCounterRows)
    .refine(
      (rows) => new Set(rows.map((row) => rowKey(row))).size === rows.length,
      { message: "Counts must be unique per key, subkey, and world" },
    ),
  tracked: z
    .array(GameCounterTrackedSchema)
    .max(INGEST_CONTRACT.maxGameCounters),
});
export type GameCountersEvent = z.infer<typeof GameCountersEventSchema>;
