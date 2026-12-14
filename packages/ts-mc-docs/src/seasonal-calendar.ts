import { z } from "astro/zod";

export type SeasonalEvent = {
  id: string;
  title: string;
  theme: string;
  firstDay: string;
  lastDay: string;
  tagline: string;
  activities: string[];
};

export type CalendarMonth = { year: number; month: number };

export type CalendarDay = {
  date: string;
  day: number;
  inMonth: boolean;
  event?: SeasonalEvent;
};

const pacific = new Intl.DateTimeFormat("en-CA", {
  timeZone: "America/Los_Angeles",
  year: "numeric",
  month: "2-digit",
  day: "2-digit",
});
const monthLabel = new Intl.DateTimeFormat("en-US", {
  month: "long",
  year: "numeric",
  timeZone: "UTC",
});
const dateLabel = new Intl.DateTimeFormat("en-US", {
  month: "long",
  day: "numeric",
  timeZone: "UTC",
});

export function pacificCalendarDay(now: Date): string {
  const fields = new Map(
    pacific.formatToParts(now).map((part) => [part.type, part.value]),
  );
  return [fields.get("year"), fields.get("month"), fields.get("day")].join("-");
}

export function readCalendarMonth(
  value: string | null,
): CalendarMonth | undefined {
  const match = /^([1-9]\d{3})-(0[1-9]|1[0-2])$/u.exec(value ?? "");
  if (match === null) return undefined;
  return { year: Number(match[1]), month: Number(match[2]) };
}

export function calendarMonthKey(month: CalendarMonth): string {
  return `${String(month.year)}-${String(month.month).padStart(2, "0")}`;
}

export function formatCalendarMonth(month: CalendarMonth): string {
  return monthLabel.format(Date.UTC(month.year, month.month - 1));
}

export function shiftCalendarMonth(
  month: CalendarMonth,
  offset: number,
): CalendarMonth {
  const shifted = new Date(Date.UTC(month.year, month.month - 1 + offset));
  return readCalendarMonth(shifted.toISOString().slice(0, 7)) ?? month;
}

function eventOnDay(events: readonly SeasonalEvent[], day: string) {
  return events.find(({ firstDay, lastDay }) =>
    firstDay <= lastDay
      ? day >= firstDay && day <= lastDay
      : day >= firstDay || day <= lastDay,
  );
}

export function calendarDays(
  month: CalendarMonth,
  events: readonly SeasonalEvent[],
): CalendarDay[] {
  const monthStart = new Date(Date.UTC(month.year, month.month - 1));
  const leadingDays = monthStart.getUTCDay();
  const monthLength = new Date(
    Date.UTC(month.year, month.month, 0),
  ).getUTCDate();
  const count = Math.ceil((leadingDays + monthLength) / 7) * 7;

  return Array.from({ length: count }, (_, index) => {
    const day = new Date(
      Date.UTC(month.year, month.month - 1, index - leadingDays + 1),
    );
    const date = day.toISOString().split("T")[0] ?? "";
    const inMonth = day.getUTCMonth() === month.month - 1;
    const event = inMonth ? eventOnDay(events, date.slice(-5)) : undefined;
    return {
      date,
      day: day.getUTCDate(),
      inMonth,
      ...(event === undefined ? {} : { event }),
    };
  });
}

export function calendarMonthEvents(
  month: CalendarMonth,
  events: readonly SeasonalEvent[],
): SeasonalEvent[] {
  const visible = new Set<SeasonalEvent>();
  for (const day of calendarDays(month, events)) {
    if (day.event !== undefined) visible.add(day.event);
  }
  return [...visible];
}

export function formatSeasonalDates(event: SeasonalEvent): string {
  const { firstDay, lastDay } = event;
  const start = dateLabel.format(new Date(`2025-${firstDay}T00:00:00Z`));
  if (firstDay === lastDay) return start;
  const end =
    firstDay.slice(0, 2) === lastDay.slice(0, 2)
      ? String(Number(lastDay.slice(3)))
      : dateLabel.format(new Date(`2025-${lastDay}T00:00:00Z`));
  return `${start}–${end}`;
}

const SeasonalEventSchema = z.strictObject({
  id: z.string(),
  title: z.string(),
  theme: z.string(),
  firstDay: z.string(),
  lastDay: z.string(),
  tagline: z.string(),
  activities: z.array(z.string()),
});

const SeasonalEventsSchema = z.array(SeasonalEventSchema);

export function parseSeasonalEvents(json: string): SeasonalEvent[] {
  return SeasonalEventsSchema.parse(JSON.parse(json));
}
