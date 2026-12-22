import { z } from "zod";
import type { MediaCapacityObservation } from "#generated/prisma/client.ts";
import {
  CapacityRoleSchema,
  CapacitySampleReasonSchema,
  CAPACITY_MAX_BYTES,
} from "#shared/capacity/contract.ts";

const SampleRecordSchema = z.discriminatedUnion("outcome", [
  z.strictObject({
    outcome: z.literal("unavailable"),
    reason: CapacitySampleReasonSchema,
    completedAt: z.date(),
  }),
  z.strictObject({
    outcome: z.literal("observed"),
    observedAt: z.date(),
    completedAt: z.date(),
    totalBytes: z.bigint().positive().max(CAPACITY_MAX_BYTES),
    availableBytes: z.bigint().nonnegative().max(CAPACITY_MAX_BYTES),
  }),
]);

export function decodeCapacityRow(row: MediaCapacityObservation) {
  const role = CapacityRoleSchema.parse(row.role);
  const sample = SampleRecordSchema.parse(
    row.outcome === "unavailable"
      ? {
          outcome: row.outcome,
          reason: row.reason,
          completedAt: row.completedAt,
        }
      : {
          outcome: row.outcome,
          observedAt: row.observedAt,
          completedAt: row.completedAt,
          totalBytes: row.totalBytes,
          availableBytes: row.availableBytes,
        },
  );
  if (
    sample.outcome === "observed" &&
    (sample.availableBytes > sample.totalBytes ||
      sample.observedAt > sample.completedAt)
  )
    throw new Error("Invalid stored capacity sample");
  return { role, sample };
}

export type CapacityRecord = ReturnType<typeof decodeCapacityRow>;
