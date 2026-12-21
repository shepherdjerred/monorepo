import { z } from "zod";

const Text = z.string().trim().min(1);
const MonthDay = z
  .string()
  .refine(
    (value) => z.iso.date().safeParse(`2025-${value}`).success,
    "Expected an annual date (MM-dd, excluding February 29)",
  );
const Moments = z.strictObject({ reminder: Text, start: Text, lastDay: Text });
const DiscordMoments = Moments.extend({
  reminder: Text.max(2000),
  start: Text.max(2000),
  lastDay: Text.max(2000),
  images: z.array(z.url()).max(4).optional(),
});
const ForumCopy = z.strictObject({ title: Text.max(150), body: Text });
const SeasonEvent = z.strictObject({
  id: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  title: Text,
  theme: z.string().regex(/^[a-z][a-z0-9_-]{0,31}$/),
  currency: z.string().regex(/^[a-z][a-z0-9_]{0,31}$/),
  shopGraceDays: z.int().nonnegative().optional(),
  commandAlias: z
    .union([z.literal(""), z.string().regex(/^[a-z][a-z0-9_]{0,31}$/)])
    .optional(),
  firstDay: MonthDay,
  lastDay: MonthDay,
  copy: z.strictObject({
    tagline: Text,
    motd: Text,
    tab: Text,
    joinBanner: Text,
    broadcast: Moments,
    discord: DiscordMoments,
    forum: ForumCopy,
  }),
  // Paper validates gameplay activity records and their completion references.
  completionHunt: z.string(),
  completionGoal: z.string(),
  completionContribution: z.int().nonnegative(),
  activities: z.array(z.record(z.string(), z.unknown())).min(1),
});

type SeasonEvent = z.infer<typeof SeasonEvent>;

function contains(event: SeasonEvent, day: string): boolean {
  return event.firstDay <= event.lastDay
    ? day >= event.firstDay && day <= event.lastDay
    : day >= event.firstDay || day <= event.lastDay;
}

export const STORM_SEASONAL_TIME_ZONE = "America/Los_Angeles";
export const STORM_SEASONAL_SCHEDULE_ID = "the-storm-seasonal-calendar";
export const StormSeasonalCalendar = z
  .strictObject({
    mainWorld: Text,
    timeZone: z.literal(STORM_SEASONAL_TIME_ZONE),
    events: z.array(SeasonEvent).min(1),
  })
  .superRefine(({ events }, context) => {
    for (const [index, event] of events.entries()) {
      for (const other of events.slice(0, index)) {
        if (
          event.id === other.id ||
          contains(event, other.firstDay) ||
          contains(other, event.firstDay)
        ) {
          context.addIssue({
            code: "custom",
            path: ["events", index],
            message: `${event.id} duplicates or overlaps ${other.id}`,
          });
        }
      }
    }
  });

export type StormSeasonalCalendar = z.infer<typeof StormSeasonalCalendar>;
export type SeasonalAnnouncementKind = keyof z.infer<typeof Moments>;
export type SeasonalAnnouncement = {
  readonly eventId: string;
  readonly year: number;
  readonly kind: SeasonalAnnouncementKind;
  readonly discord: string;
  readonly discordImages: string[];
  readonly inGame: string;
  readonly forum: z.infer<typeof ForumCopy> | null;
};

const PacificDate = new Intl.DateTimeFormat("en-CA", {
  timeZone: STORM_SEASONAL_TIME_ZONE,
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});

export function stormSeasonalDate(instant: Date): string {
  return z.iso.date().parse(PacificDate.format(instant));
}

function shiftedDate(day: string, days: number): string {
  const utcDay = new Date(`${day}T00:00:00.000Z`);
  utcDay.setUTCDate(utcDay.getUTCDate() + days);
  return utcDay.toISOString().slice(0, 10);
}

function extractForumImages(body: string): string[] {
  const matches = [
    ...body.matchAll(/\[IMG\](https?:\/\/[^[\]\s]+)\[\/IMG\]/gi),
  ];
  const urls: string[] = [];
  for (const match of matches) {
    const url = match[1];
    if (url !== undefined && !urls.includes(url)) {
      urls.push(url);
    }
    if (urls.length >= 4) break;
  }
  return urls;
}

function announcement(
  event: SeasonEvent,
  year: number,
  kind: SeasonalAnnouncementKind,
): SeasonalAnnouncement {
  const discordImages =
    event.copy.discord.images ??
    (kind === "start" ? extractForumImages(event.copy.forum.body) : []);
  return {
    eventId: event.id,
    year,
    kind,
    discord: event.copy.discord[kind],
    discordImages,
    inGame: event.copy.broadcast[kind],
    forum: kind === "start" ? event.copy.forum : null,
  };
}

export function dueAnnouncements(
  calendar: StormSeasonalCalendar,
  date: string,
): SeasonalAnnouncement[] {
  const today = z.iso.date().parse(date);
  const inThreeDays = shiftedDate(today, 3);
  const year = Number(today.slice(0, 4));
  const day = today.slice(5);
  const due: SeasonalAnnouncement[] = [];
  for (const event of calendar.events) {
    if (event.firstDay === inThreeDays.slice(5)) {
      due.push(
        announcement(event, Number(inThreeDays.slice(0, 4)), "reminder"),
      );
    }
    if (event.firstDay === day) {
      due.push(announcement(event, year, "start"));
    }
    if (event.lastDay === day) {
      const occurrenceYear = event.firstDay > event.lastDay ? year - 1 : year;
      due.push(announcement(event, occurrenceYear, "lastDay"));
    }
  }
  return due;
}
