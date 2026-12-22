import { z } from "zod";
import { IsoTimestampSchema, SkinHashFieldSchema } from "./contract.ts";
import {
  SeasonalActiveEventSnapshotSchema,
  SeasonalActivitySnapshotSchema,
  SeasonalStandingSnapshotSchema,
  SeasonalUpcomingEventSnapshotSchema,
} from "./ingest-seasonal-schemas.ts";

export const SeasonalStandingViewSchema = z.strictObject({
  ...SeasonalStandingSnapshotSchema.shape,
  skinHash: SkinHashFieldSchema,
});
export type SeasonalStandingView = z.infer<typeof SeasonalStandingViewSchema>;

export const SeasonalActivityViewSchema = z.strictObject({
  ...SeasonalActivitySnapshotSchema.shape,
  leaders: z.array(SeasonalStandingViewSchema),
});
export type SeasonalActivityView = z.infer<typeof SeasonalActivityViewSchema>;

export const SeasonalActiveEventViewSchema = z.strictObject({
  ...SeasonalActiveEventSnapshotSchema.shape,
  activities: z.array(SeasonalActivityViewSchema),
});
export type SeasonalActiveEventView = z.infer<
  typeof SeasonalActiveEventViewSchema
>;

export const SeasonalSnapshotViewSchema = z.strictObject({
  capturedAt: IsoTimestampSchema,
  timeZone: z.string(),
  activeEvents: z.array(SeasonalActiveEventViewSchema),
  upcomingEvents: z.array(SeasonalUpcomingEventSnapshotSchema),
});
export type SeasonalSnapshotView = z.infer<typeof SeasonalSnapshotViewSchema>;

export const SeasonalOverviewResponseSchema = z.strictObject({
  generatedAt: IsoTimestampSchema,
  snapshot: SeasonalSnapshotViewSchema.nullable(),
});
export type SeasonalOverviewResponse = z.infer<
  typeof SeasonalOverviewResponseSchema
>;
