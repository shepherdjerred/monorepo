import { z } from "zod";
import {
  GameModeSchema,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlatformSchema,
  PlayerUuidSchema,
  SessionSummarySchema,
  WorldBucketSchema,
} from "./contract.ts";

export const HISTORY_PAGE_SIZE = 25;
export const CO_PLAY_DAYS = 30;
export const FRIEND_SNAPSHOT_MAX_AGE_MS = 10 * 60_000;
const day = z.iso
  .date()
  .min(10)
  .regex(/^[1-9]/u);
export const PlayerHistoryFiltersSchema = z
  .strictObject({
    from: day.optional(),
    to: day.optional(),
    world: WorldBucketSchema.optional(),
    mode: GameModeSchema.optional(),
    platform: PlatformSchema.optional(),
    sort: z
      .enum(["newest", "oldest", "active", "pvp", "mobs"])
      .default("newest"),
    page: z
      .string()
      .regex(/^[1-9]\d{0,8}$/u)
      .transform(Number)
      .default(1),
  })
  .refine(
    ({ from, to }) => from === undefined || to === undefined || from <= to,
    "Start date must be on or before end date.",
  );
export type PlayerHistoryFilters = z.infer<typeof PlayerHistoryFiltersSchema>;

export const PlayerHistoryResponseSchema = z.strictObject({
  page: z.number().int().positive(),
  total: NonNegIntSchema,
  bestActiveMs: NonNegIntSchema.nullable(),
  bestPvpKills: NonNegIntSchema.nullable(),
  bestMobKills: NonNegIntSchema.nullable(),
  sessions: z.array(SessionSummarySchema).max(HISTORY_PAGE_SIZE),
});
export type PlayerHistoryResponse = z.infer<typeof PlayerHistoryResponseSchema>;

export const OwnerSocialResponseSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  checkedAt: IsoTimestampSchema,
  updatedAt: IsoTimestampSchema,
  friends: z.array(
    z.strictObject({
      uuid: PlayerUuidSchema,
      name: z.string().nullable(),
      since: IsoTimestampSchema,
      sharedMs: NonNegIntSchema,
      lastTogether: IsoTimestampSchema.nullable(),
    }),
  ),
});
export type OwnerSocialResponse = z.infer<typeof OwnerSocialResponseSchema>;
