import { z } from "zod";
import {
  DayStringSchema,
  IsoTimestampSchema,
  NonNegIntSchema,
} from "./contract.ts";

/** Safety records older than this many whole UTC days are removed. */
export const STAFF_RECORD_RETENTION_DAYS = 30;

/** The Moderation page lists at most this many records. */
export const MODERATION_LIST_LIMIT = 200;

/** `report` counts what `delete` would remove and changes nothing. */
export const StaffRetentionModeSchema = z.enum(["off", "report", "delete"]);
export type StaffRetentionMode = z.infer<typeof StaffRetentionModeSchema>;

export const StaffRetentionRequestSchema = z.strictObject({
  /** Null on a run's first call; then the day the first answer named. */
  cutoffDay: DayStringSchema.nullable(),
  cursor: z.string().max(512).nullable(),
});

/** Counts and dates only: a record's text and player never leave the service. */
export const StaffRetentionPageSchema = z.strictObject({
  mode: StaffRetentionModeSchema,
  cutoffDay: DayStringSchema,
  expired: NonNegIntSchema,
  kept: NonNegIntSchema,
  deleted: NonNegIntSchema,
  oldest: IsoTimestampSchema.nullable(),
  newest: IsoTimestampSchema.nullable(),
  nextCursor: z.string().nullable(),
});
export type StaffRetentionPage = z.infer<typeof StaffRetentionPageSchema>;

export const StaffEvidencePartSchema = z.strictObject({
  index: NonNegIntSchema,
  count: NonNegIntSchema,
  text: z.string(),
});
/** Answered with 200, because the forum's proxy turns other statuses into errors. */
export const StaffEvidenceExpiredSchema = z.strictObject({
  expired: z.literal(true),
  retentionDays: NonNegIntSchema,
  message: z.string(),
});
export const StaffEvidenceResponseSchema = z.union([
  StaffEvidencePartSchema,
  StaffEvidenceExpiredSchema,
]);
export const STAFF_EVIDENCE_EXPIRED: z.infer<
  typeof StaffEvidenceExpiredSchema
> = {
  expired: true,
  retentionDays: STAFF_RECORD_RETENTION_DAYS,
  message: `This record expired: safety records are kept here for ${String(STAFF_RECORD_RETENTION_DAYS)} days. To find it in the game, run /safety search <player> before:<date>, for example before:2026-11-25. Dates are UTC.`,
};
