import { z } from "zod";
import { ConnectionReportCodeSchema } from "./connection-diagnostics.ts";
import {
  IsoTimestampSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  NullablePingSchema,
  PlatformSchema,
  PlayerUuidSchema,
  UuidSchema,
} from "./contract.ts";

export const OWNER_VISIT_LIMIT = 12;
export const MIN_COMPARISON_PLAYERS = 5;

// These times mark saved interval boundaries. They do not date a game reply.
const ReadingSchema = z.strictObject({
  recordedAt: IsoTimestampSchema,
  pingMs: NullablePingSchema.unwrap(),
});

export const ConnectionVisitSchema = z.strictObject({
  sessionId: UuidSchema,
  startedAt: IsoTimestampSchema,
  endedAt: IsoTimestampSchema.nullable(),
  connectedMs: NonNegIntSchema,
  platform: PlatformSchema,
  outcome: z.enum([
    "ongoing",
    "disconnect",
    "timeout",
    "shutdown",
    "other",
    "unknown",
  ]),
  recordedCount: NonNegIntSchema,
  firstReading: ReadingSchema.nullable(),
  lastReading: ReadingSchema.nullable(),
  comparedAt: IsoTimestampSchema.nullable(),
  medianPingMs: NonNegFloatSchema.nullable(),
  peerComparison: z
    .strictObject({
      players: NonNegIntSchema.min(MIN_COMPARISON_PLAYERS),
      medianPingMs: NonNegFloatSchema,
      timeoutObserved: z.boolean(),
    })
    .nullable(),
  tickSample: z
    .strictObject({
      capturedAt: IsoTimestampSchema,
      tps1m: NonNegFloatSchema,
    })
    .nullable(),
  reportCode: ConnectionReportCodeSchema.nullable(),
});
export type ConnectionVisit = z.infer<typeof ConnectionVisitSchema>;

export const OwnerConnectionResponseSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  checkedAt: IsoTimestampSchema,
  visits: z.array(ConnectionVisitSchema).max(OWNER_VISIT_LIMIT),
});
export type OwnerConnectionResponse = z.infer<
  typeof OwnerConnectionResponseSchema
>;
