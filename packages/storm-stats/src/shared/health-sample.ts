import { z } from "zod";
import {
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
} from "./contract.ts";
import { ServerHealthSnapshotSchema } from "./ingest-domain-schemas.ts";

export const ServerHealthDetailSchema = z.strictObject({
  ...ServerHealthSnapshotSchema.shape,
  capturedAt: IsoTimestampSchema,
});
export type ServerHealthDetail = z.infer<typeof ServerHealthDetailSchema>;

export const HEALTH_IMPACT_MINUTES = 5;
export const HIGH_LATENCY_MS = 200;
const timeoutFields = {
  timeouts: NonNegIntSchema,
  timedOutPlayers: NonNegIntSchema,
};

export const ConnectionHistorySchema = z.strictObject({
  ...timeoutFields,
  bucketMinutes: z.number().int().positive(),
  buckets: z
    .array(
      z.strictObject({
        ...timeoutFields,
        startedAt: IsoTimestampSchema,
        endedAt: IsoTimestampSchema,
        players: NonNegIntSchema,
        measuredPlayers: NonNegIntSchema,
        pingP50: NonNegIntSchema.nullable(),
        pingP95: NonNegIntSchema.nullable(),
        pingMax: NonNegIntSchema.nullable(),
        minTps: NonNegFloatSchema.nullable(),
        inspectAt: IsoTimestampSchema.nullable(),
      }),
    )
    .max(337),
});
export type ConnectionHistory = z.infer<typeof ConnectionHistorySchema>;

export const ServerHealthSampleSchema = z.strictObject({
  sample: ServerHealthDetailSchema,
  onlinePlayers: NonNegIntSchema,
  sessions: NonNegIntSchema,
  measuredSessions: NonNegIntSchema,
  highLatencySessions: NonNegIntSchema,
  pingP50: NonNegIntSchema.nullable(),
  pingP95: NonNegIntSchema.nullable(),
  pingP99: NonNegIntSchema.nullable(),
  pingMax: NonNegIntSchema.nullable(),
  timedOutPlayers: NonNegIntSchema,
  endings: z.strictObject({
    disconnected: NonNegIntSchema,
    timedOut: NonNegIntSchema,
    shutdown: NonNegIntSchema,
    other: NonNegIntSchema,
  }),
});
export type ServerHealthSample = z.infer<typeof ServerHealthSampleSchema>;
