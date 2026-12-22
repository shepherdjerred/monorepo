import { z } from "zod";

export const RuntimeModeSchema = z.enum(["active", "paused"]);

export const SetRuntimeSchema = z.strictObject({
  mode: RuntimeModeSchema,
  expectedVersion: z.int().nonnegative(),
  reason: z.string().max(500).nullable().optional(),
});

export const RuntimeStateSchema = z.strictObject({
  mode: RuntimeModeSchema,
  reason: z.string().nullable(),
  recoveryEpoch: z.int().nonnegative(),
  version: z.int().nonnegative(),
  updatedAt: z.iso.datetime(),
});
