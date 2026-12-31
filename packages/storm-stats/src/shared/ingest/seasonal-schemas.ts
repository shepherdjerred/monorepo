import { z } from "zod";
import {
  BoundedNameSchema,
  DayStringSchema,
  NonNegIntSchema,
  PlayerUuidSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export const SeasonalStandingSnapshotSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: BoundedNameSchema,
  value: NonNegIntSchema,
});
export type SeasonalStandingSnapshot = z.infer<
  typeof SeasonalStandingSnapshotSchema
>;

export const SeasonalActivitySnapshotSchema = z.strictObject({
  id: z.string().min(1).max(80),
  name: z.string().min(1).max(120),
  kind: z.string().min(1).max(40),
  total: NonNegIntSchema,
  target: NonNegIntSchema,
  participants: NonNegIntSchema,
  leaders: z.array(SeasonalStandingSnapshotSchema).max(50),
});
export type SeasonalActivitySnapshot = z.infer<
  typeof SeasonalActivitySnapshotSchema
>;

export const SeasonalActiveEventSnapshotSchema = z.strictObject({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(120),
  theme: z.string().min(1).max(80),
  currency: z.string().min(1).max(80),
  firstDay: DayStringSchema,
  lastDay: DayStringSchema,
  inGracePeriod: z.boolean(),
  activities: z.array(SeasonalActivitySnapshotSchema).max(32),
});
export type SeasonalActiveEventSnapshot = z.infer<
  typeof SeasonalActiveEventSnapshotSchema
>;

export const SeasonalUpcomingEventSnapshotSchema = z.strictObject({
  id: z.string().min(1).max(80),
  title: z.string().min(1).max(120),
  firstDay: DayStringSchema,
  lastDay: DayStringSchema,
});
export type SeasonalUpcomingEventSnapshot = z.infer<
  typeof SeasonalUpcomingEventSnapshotSchema
>;

export const SeasonalSnapshotSchema = z.strictObject({
  timeZone: z.string().min(1).max(80),
  activeEvents: z.array(SeasonalActiveEventSnapshotSchema).max(16),
  upcomingEvents: z.array(SeasonalUpcomingEventSnapshotSchema).max(16),
});
export type SeasonalSnapshot = z.infer<typeof SeasonalSnapshotSchema>;
