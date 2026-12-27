import { z } from "zod";
import { ActivityGroupSchema, PlatformSchema } from "./contract.ts";

export const EXPLORE_METRICS = [
  "players",
  "newPlayers",
  "returningPlayers",
  "activeHours",
  "connectedHours",
  "sessions",
] as const;
export const HORIZONS = ["d1", "d7", "d30", "w1", "w2", "w4"] as const;
export const MILESTONES = ["ten", "spawn", "town", "quest"] as const;
export const EXPLORE_PAGE_SIZE = 20;
export type Horizon = (typeof HORIZONS)[number];
export type Milestone = (typeof MILESTONES)[number];
export type ExploreMetric = (typeof EXPLORE_METRICS)[number];

const date = z.iso
  .date()
  .refine((day) => day >= "2000-01-01", "Dates must be in 2000 or later.");
const filters = z.strictObject({
  range: z.enum(["today", "yesterday", "7full", "7d", "30d", "90d"]).optional(),
  from: date.optional(),
  to: date.optional(),
  section: z
    .enum(["activity", "retention", "community", "acquisition"])
    .default("activity"),
  metric: z.enum(EXPLORE_METRICS).default("players"),
  group: ActivityGroupSchema.optional(),
  platform: PlatformSchema.optional(),
  milestone: z.enum(MILESTONES).optional(),
  outcome: z.enum(["yes", "no", "unknown"]).optional(),
  day: date.optional(),
  cohort: date.optional(),
  horizon: z.enum(HORIZONS).optional(),
  result: z.enum(["returned", "absent", "eligible"]).optional(),
  sort: z.enum(["hours", "sessions", "name", "recent"]).default("hours"),
  page: z.coerce.number().int().positive().max(100_000).default(1),
});

export const ExploreQuerySchema = filters
  .refine(
    (q) =>
      q.section === "activity" ||
      q.section === "retention" ||
      [q.platform, q.group, q.milestone, q.day, q.cohort, q.horizon].every(
        (item) => item === undefined,
      ),
    "Community and acquisition reports use the full server.",
  )
  .refine(
    (q) =>
      (q.from === undefined) === (q.to === undefined) &&
      (q.from === undefined || q.range === undefined),
    "Choose a preset or both dates.",
  )
  .refine(
    (q) =>
      q.from === undefined ||
      q.to === undefined ||
      (q.from <= q.to &&
        Date.parse(q.to) - Date.parse(q.from) < 90 * 86_400_000),
    "Choose 1–90 days in order.",
  )
  .refine(
    (q) => (q.milestone === undefined) === (q.outcome === undefined),
    "Choose a milestone and its outcome.",
  )
  .refine(
    (q) =>
      q.section === "retention"
        ? q.day === undefined
        : q.cohort === undefined && !q.horizon && !q.result,
    "Choose a day for activity or a cohort for retention.",
  )
  .refine(
    (q) => q.result === undefined || q.horizon !== undefined,
    "Choose a return window.",
  );
export type ExploreQuery = z.infer<typeof ExploreQuerySchema>;

const count = z.number().int().nonnegative();
const coverage = z.enum(["unavailable", "partial", "complete"]);
const summary = z.object({
  from: z.iso.date(),
  to: z.iso.date(),
  coverage,
  players: count,
  newPlayers: count,
  returningPlayers: count,
  activeHours: z.number().nullable(),
  connectedHours: z.number().nullable(),
  sessions: count.nullable(),
});
const rate = z.object({
  eligible: count,
  returned: count,
  pending: count,
  unavailable: count,
  live: count,
  percent: z.number().nullable(),
});
export type ReturnRate = z.infer<typeof rate>;
const cohort = z.object({
  week: z.iso.date(),
  size: count,
  rates: z.record(z.enum(HORIZONS), rate),
});
const feature = z.object({
  feature: z.string(),
  action: z.string(),
  users: count,
  events: count,
  repeatUsers: count,
});
export const JOIN_BUCKETS = [
  "ts-mc.net",
  "mc.ts-mc.net",
  "join.ts-mc.net",
  "minecraft.ts-mc.net",
  "unattributed",
] as const;
const acquisition = z.object({
  web: z.object({
    visits: count.nullable(),
    copies: count.nullable(),
    coverage,
  }),
  sources: z.array(
    z.object({
      address: z.enum(JOIN_BUCKETS),
      sessions: count,
      firstJoins: count,
      bounces: count,
    }),
  ),
});
const community = z.object({
  townKnown: count,
  townMembers: count,
  friendsUpdatedAt: z.string().nullable(),
  friendships: count.nullable(),
  playersWithFriends: count.nullable(),
  sampled: count,
  playedTogether: count.nullable(),
});
const distribution = z.object({
  samples: count,
  median: z.number().nullable(),
  p90: z.number().nullable(),
});
const absence = z.object({ eligible: count, players: count });
const engagement = z.object({
  completedMinutes: distribution,
  activationMinutes: distribution,
  powerLevel: distribution,
  quests: distribution,
  reactivated: absence,
  noReturn: absence,
});
export const ExploreResponseSchema = z.object({
  asOf: z.string(),
  today: z.iso.date(),
  trackedFrom: z.iso.date().nullable(),
  observedThrough: z.iso.date().nullable(),
  current: summary,
  engagement: engagement.nullable(),
  previous: summary,
  days: z.array(z.object({ current: summary, previous: summary })),
  cohorts: z.array(cohort),
  rates: cohort.shape.rates,
  previousRates: cohort.shape.rates,
  acquisition: acquisition.nullable(),
  community: community.nullable(),
  comparisons: z.array(
    z.object({
      milestone: z.enum(MILESTONES),
      outcome: z.enum(["yes", "no", "unknown"]),
      size: count,
      d7: rate,
    }),
  ),
  features: z.object({
    coverage,
    since: z.string().nullable(),
    through: z.string().nullable(),
    actions: z.array(feature),
  }),
  total: count,
  rows: z.array(
    z.object({
      uuid: z.string(),
      name: z.string(),
      platform: PlatformSchema,
      firstDay: z.iso.date(),
      activeHours: z.number().nullable(),
      connectedHours: z.number().nullable(),
      sessions: count.nullable(),
    }),
  ),
});
export type ExploreResponse = z.infer<typeof ExploreResponseSchema>;

export const OverviewActivitySchema = ExploreResponseSchema.pick({
  current: true,
  previous: true,
  days: true,
  cohorts: true,
  today: true,
}).extend({ cohortFrom: z.iso.date() });
export type OverviewActivity = z.infer<typeof OverviewActivitySchema>;
