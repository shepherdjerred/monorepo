import {
  CAPACITY_ROLES,
  CAPACITY_SAMPLE_MAX_AGE_MS,
  type CapacityRole,
} from "#shared/capacity/contract.ts";
import {
  CapacityViewSchema,
  type CapacityRoleView,
  type CapacityPublicReason,
} from "#shared/capacity/view.ts";
import type { CapacityRecord } from "./records.ts";

export type CapacitySnapshot = {
  rows: CapacityRecord[];
};

export function projectCapacity(
  snapshot: CapacitySnapshot,
  options: { samplingEnabled: boolean; now: Date },
) {
  if (
    new Set(snapshot.rows.map((row) => row.role)).size !== snapshot.rows.length
  )
    throw new Error("Duplicate capacity role");
  return CapacityViewSchema.parse({
    schemaVersion: 1,
    samplingEnabled: options.samplingEnabled,
    asOf: options.now.toISOString(),
    roles: CAPACITY_ROLES.map((role) =>
      projectRole(
        role,
        snapshot.rows.find((row) => row.role === role),
        options.now,
      ),
    ),
  });
}

function projectRole(
  role: CapacityRole,
  row: CapacityRecord | undefined,
  now: Date,
): CapacityRoleView {
  const sample = row?.sample;
  const sampledAt =
    sample?.outcome === "observed" && sample.observedAt <= now
      ? sample.observedAt.toISOString()
      : null;
  const result = (
    state: CapacityRoleView["state"],
    reason: CapacityPublicReason,
  ): CapacityRoleView => ({
    role,
    state,
    reason,
    sampledAt,
    totalBytes: null,
    availableBytes: null,
  });
  if (sample === undefined) return result("missing", "sample_missing");
  if (
    sample.completedAt > now ||
    (sample.outcome === "observed" && sample.observedAt > now)
  )
    return result("future", "sample_future");
  if (sample.outcome === "unavailable")
    return result("unavailable", sample.reason);
  if (now.getTime() - sample.observedAt.getTime() > CAPACITY_SAMPLE_MAX_AGE_MS)
    return result("stale", "sample_stale");
  return {
    role,
    state: "current",
    reason: null,
    sampledAt,
    totalBytes: sample.totalBytes.toString(),
    availableBytes: sample.availableBytes.toString(),
  };
}
