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
  // Left out of public answers while too few players are online.
  activeRwfMatches: NonNegIntSchema.optional(),
  activeArenaRuns: NonNegIntSchema.optional(),
});
export type ServerHealthDetail = z.infer<typeof ServerHealthDetailSchema>;

export const HEALTH_IMPACT_MINUTES = 5;
export const HIGH_LATENCY_MS = 200;
export const HEALTH_WINDOW_SETTINGS = {
  "24h": { days: 1, bucketMinutes: 5 },
  "7d": { days: 7, bucketMinutes: 30 },
  "30d": { days: 30, bucketMinutes: 120 },
} as const;

// A rolling window can intersect partial clock-aligned buckets at both ends.
const MAX_CONNECTION_BUCKETS = Math.max(
  ...Object.values(HEALTH_WINDOW_SETTINGS).map(
    ({ days, bucketMinutes }) =>
      Math.ceil((days * 24 * 60) / bucketMinutes) + 1,
  ),
);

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
    .max(MAX_CONNECTION_BUCKETS),
});
export type ConnectionHistory = z.infer<typeof ConnectionHistorySchema>;

export const ServerHealthSampleSchema = z.strictObject({
  sample: ServerHealthDetailSchema,
  onlinePlayers: NonNegIntSchema,
  sessions: NonNegIntSchema,
  measuredSessions: NonNegIntSchema,
  /** Null when the ping figures are one player's own. */
  highLatencySessions: NonNegIntSchema.nullable(),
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
