/**
 * The trends on "Server and trends". It is the explore report with three
 * differences: players are listed by the redesign's rules, there is no
 * comparison that reaches back before the records, and joins are server-wide
 * totals. Join addresses and refused logins have no field here.
 */
import { z } from "zod";
import { ExploreResponseSchema } from "@shepherdjerred/storm-stats/shared/explore.ts";
import {
  DayStringSchema,
  GameModeSchema,
  NonNegFloatSchema,
  NonNegIntSchema,
  WorldBucketSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export const SERVER_EXPLORE_API_PATH = "/api/v1/server-page/explore";

const report = ExploreResponseSchema.shape;

export const ServerExploreResponseSchema = z.strictObject({
  today: DayStringSchema,
  /** The first Pacific day with records; nothing earlier is charted. */
  recordsSince: DayStringSchema,
  current: report.current,
  /** Null when the period before starts earlier than the records. */
  previous: report.current.nullable(),
  days: z.array(
    z.strictObject({
      current: report.current,
      previous: report.current.nullable(),
    }),
  ),
  engagement: report.engagement,
  cohorts: report.cohorts,
  rates: report.rates,
  previousRates: report.rates.nullable(),
  comparisons: report.comparisons,
  features: report.features,
  /** Null outside the community section. */
  community: report.community,
  joins: z
    .strictObject({ sessions: NonNegIntSchema, firstJoins: NonNegIntSchema })
    .nullable(),
  playtime: z.strictObject({
    worlds: z.array(
      z.strictObject({ world: WorldBucketSchema, hours: NonNegFloatSchema }),
    ),
    modes: z.array(
      z.strictObject({ mode: GameModeSchema, hours: NonNegFloatSchema }),
    ),
  }),
  players: z.strictObject({
    total: NonNegIntSchema,
    rows: report.rows,
  }),
});
export type ServerExploreResponse = z.infer<typeof ServerExploreResponseSchema>;
