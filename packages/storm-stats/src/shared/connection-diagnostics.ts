import { z } from "zod";
import INGEST_CONTRACT from "#contracts/ingest-v1.json" with { type: "json" };
import {
  BoundedNameSchema,
  IsoTimestampSchema,
  PlayerUuidSchema,
  UuidSchema,
} from "./contract.ts";

const Counter = z.number().int().nonnegative().max(Number.MAX_SAFE_INTEGER);

const ConnectionSecondSchema = z.strictObject({
  ageSeconds: z
    .number()
    .int()
    .min(0)
    .max(INGEST_CONTRACT.maxConnectionDiagnosticSamples - 1),
  keepalivesSent: Counter,
  replies: Counter,
  lastRttMs: Counter.nullable(),
  oldestPendingMs: Counter.nullable(),
  chunksSent: Counter,
  outboundBytes: Counter,
  inboundBytes: Counter,
});

const Samples = z
  .array(ConnectionSecondSchema)
  .min(1)
  .max(INGEST_CONTRACT.maxConnectionDiagnosticSamples)
  .refine(
    (seconds) =>
      seconds.every(
        (second, index) =>
          index === 0 ||
          second.ageSeconds < (seconds[index - 1]?.ageSeconds ?? 0),
      ),
    "Connection samples must progress from oldest to newest",
  );

export const ConnectionDiagnosticEventSchema = z.strictObject({
  type: z.literal("connection_diagnostic"),
  eventId: UuidSchema,
  occurredAt: IsoTimestampSchema,
  playerUuid: PlayerUuidSchema,
  playerName: BoundedNameSchema,
  sessionId: UuidSchema,
  reason: z.literal("timeout"),
  samples: Samples,
});
export type ConnectionDiagnosticEvent = z.infer<
  typeof ConnectionDiagnosticEventSchema
>;

export const ConnectionReportCodeSchema = z.string().regex(/^[A-F0-9]{12}$/u);
export function connectionReportCode(eventId: string): string {
  return eventId.replaceAll("-", "").slice(0, 12).toUpperCase();
}

export const ConnectionReportSummarySchema = z.strictObject({
  code: ConnectionReportCodeSchema,
  occurredAt: IsoTimestampSchema,
  playerName: BoundedNameSchema,
});
export const ConnectionReportsSchema = z
  .array(ConnectionReportSummarySchema)
  .max(25);
export const ConnectionReportSchema = ConnectionReportSummarySchema.extend({
  samples: Samples,
});
export type ConnectionReport = z.infer<typeof ConnectionReportSchema>;
