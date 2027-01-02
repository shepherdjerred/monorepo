import { z } from "zod";
import {
  DayStringSchema,
  IsoTimestampSchema,
  NonNegIntSchema,
  PlayerUuidSchema,
  SkinHashFieldSchema,
} from "@shepherdjerred/storm-stats/shared/contract.ts";

export const EVENTS_API_PATH = "/api/v1/events";

export const ACTIVITY_KINDS = [
  "doors",
  "hunt",
  "goal",
  "contest",
  "quests",
  "shop",
  "npc",
  "drops",
  "xpBoost",
] as const;
export type ActivityKind = (typeof ACTIVITY_KINDS)[number];

const MonthDaySchema = z.string().regex(/^\d{2}-\d{2}$/u);

export const EventActivitySchema = z.strictObject({
  id: z.string(),
  name: z.string(),
  kind: z.enum(ACTIVITY_KINDS),
  /** How it works, from the event's settings. */
  rules: z.array(z.string()),
  /** What counts towards a server goal; null for the other kinds. */
  howTo: z.string().nullable(),
  /** What a player's score is out of, where every score has the same limit. */
  outOf: NonNegIntSchema.nullable(),
});
export type EventActivity = z.infer<typeof EventActivitySchema>;

export const EventTextBlockSchema = z.discriminatedUnion("type", [
  z.strictObject({ type: z.literal("text"), text: z.string() }),
  z.strictObject({ type: z.literal("list"), items: z.array(z.string()) }),
]);
export type EventTextBlock = z.infer<typeof EventTextBlockSchema>;

/** What every year of an event shares: the site's copy of `seasonal.yml`. */
export const EventContentSchema = z.strictObject({
  id: z.string(),
  /** The id as it appears in addresses: `winter-vigil`. */
  slug: z.string(),
  title: z.string(),
  theme: z.string(),
  /** `MM-DD`, both included. */
  firstDay: MonthDaySchema,
  lastDay: MonthDaySchema,
  tagline: z.string(),
  /** The command that shows a player's progress, without its slash. */
  command: z.string(),
  currency: z.string(),
  shopGraceDays: NonNegIntSchema,
  about: z.array(EventTextBlockSchema),
  activities: z.array(EventActivitySchema),
});
export type EventContent = z.infer<typeof EventContentSchema>;

/** One year's run of an event. It belongs to the year it starts in. */
export const OccurrenceSchema = z.strictObject({
  year: z.number().int(),
  firstDate: DayStringSchema,
  lastDate: DayStringSchema,
  /** The last day its shop is open. */
  shopUntil: DayStringSchema,
});
export type Occurrence = z.infer<typeof OccurrenceSchema>;

export const LiveStandingSchema = z.strictObject({
  uuid: PlayerUuidSchema,
  name: z.string(),
  skinHash: SkinHashFieldSchema,
  value: NonNegIntSchema,
});

export const LiveActivitySchema = z.strictObject({
  id: z.string(),
  total: NonNegIntSchema,
  target: NonNegIntSchema,
  participants: NonNegIntSchema,
  leaders: z.array(LiveStandingSchema),
});
export type LiveActivity = z.infer<typeof LiveActivitySchema>;

/** The game server's latest standings for one run of an event. */
export const LiveEventSchema = z.strictObject({
  slug: z.string(),
  year: z.number().int(),
  firstDate: DayStringSchema,
  lastDate: DayStringSchema,
  shopUntil: DayStringSchema,
  capturedAt: IsoTimestampSchema,
  activities: z.array(LiveActivitySchema),
});
export type LiveEvent = z.infer<typeof LiveEventSchema>;

export const DatedEventSchema = z.strictObject({
  ...EventContentSchema.shape,
  occurrence: OccurrenceSchema,
});
export type DatedEvent = z.infer<typeof DatedEventSchema>;

export const EventsResponseSchema = z.strictObject({
  /** The Pacific day the answer was made on. */
  today: DayStringSchema,
  /** Every yearly event, each at its current or next run, soonest first. */
  events: z.array(DatedEventSchema),
  /** Running events, and ended ones whose shop is still open. */
  live: z.array(LiveEventSchema),
});
export type EventsResponse = z.infer<typeof EventsResponseSchema>;

export const EventResponseSchema = z.strictObject({
  today: DayStringSchema,
  event: DatedEventSchema,
  live: LiveEventSchema.nullable(),
});
export type EventResponse = z.infer<typeof EventResponseSchema>;
