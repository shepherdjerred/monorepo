import { z } from "zod";

export const LIBRARY_ROOTS = {
  movies: "/data/movies",
  tv: "/data/tv",
} as const;
export const CAPACITY_ROLES = ["movies", "tv", "downloads"] as const;
export const CAPACITY_ROOTS = {
  ...LIBRARY_ROOTS,
  downloads: "/downloads",
} as const;
export const CAPACITY_SAMPLE_MAX_AGE_MS = 900_000;
export const CAPACITY_INTERVAL_MS = 300_000;
export const CAPACITY_MAX_BYTES = 9_223_372_036_854_775_807n;

export const CapacityRoleSchema = z.enum(CAPACITY_ROLES);
export const CapacityDecimalSchema = z
  .string()
  .max(20)
  .regex(/^(?:0|[1-9]\d*)$/u);

export const CapacitySampleReasonSchema = z.enum([
  "root_configuration_mismatch",
  "root_missing",
  "root_symlink",
  "root_not_directory",
  "root_changed",
  "statfs_failed",
  "capacity_invalid",
  "capacity_overflow",
]);

export const CapacityIdentitySchema = z.strictObject({
  device: CapacityDecimalSchema,
  inode: CapacityDecimalSchema,
});

export const CapacitySampleResultSchema = z.discriminatedUnion("status", [
  z
    .strictObject({
      status: z.literal("observed"),
      observedAt: z.iso.datetime(),
      identity: CapacityIdentitySchema,
      totalBytes: z.bigint().positive().max(CAPACITY_MAX_BYTES),
      availableBytes: z.bigint().nonnegative().max(CAPACITY_MAX_BYTES),
    })
    .refine(
      (value) => value.availableBytes <= value.totalBytes,
      "Invalid available capacity",
    ),
  z.strictObject({
    status: z.literal("unavailable"),
    reason: CapacitySampleReasonSchema,
  }),
]);

export const CapacitySampleActivityResultSchema = z
  .strictObject({
    status: z.enum(["disabled", "completed"]),
    sampled: z.int().min(0).max(CAPACITY_ROLES.length),
    unavailable: z.int().min(0).max(CAPACITY_ROLES.length),
  })
  .refine(
    (value) =>
      value.sampled + value.unavailable <= CAPACITY_ROLES.length &&
      (value.status === "completed" || value.sampled + value.unavailable === 0),
    "Invalid sample counts",
  );

export type CapacityRole = z.infer<typeof CapacityRoleSchema>;
export type CapacitySampleReason = z.infer<typeof CapacitySampleReasonSchema>;
export type CapacitySampleResult = z.infer<typeof CapacitySampleResultSchema>;
export type CapacitySampleActivityResult = z.infer<
  typeof CapacitySampleActivityResultSchema
>;
export type CapacityActivities = {
  sampleMediaCapacity: () => Promise<CapacitySampleActivityResult>;
};
