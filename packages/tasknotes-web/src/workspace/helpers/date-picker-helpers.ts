import {
  addDays,
  formatMonthDay,
  formatWeekdayShort,
  isCivilDay,
  type CivilDay,
} from "#workspace/civil-day.ts";

const WEEKDAYS = [
  ["sunday", "sun"],
  ["monday", "mon"],
  ["tuesday", "tue", "tues"],
  ["wednesday", "wed"],
  ["thursday", "thu", "thur", "thurs"],
  ["friday", "fri"],
  ["saturday", "sat"],
];

const MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];

function utcWeekday(day: CivilDay): number {
  return new Date(`${day}T12:00:00Z`).getUTCDay();
}

function nextWeekday(
  today: CivilDay,
  targetDay: number,
  forceNextWeek: boolean,
): CivilDay {
  const delta = (targetDay - utcWeekday(today) + 7) % 7;
  return addDays(today, delta + (delta === 0 || forceNextWeek ? 7 : 0));
}

export type DatePreset = {
  id: string;
  label: string;
  day: CivilDay;
  hint: string;
};

export function datePickerPresets(today: CivilDay): DatePreset[] {
  const tomorrow = addDays(today, 1);
  const weekday = utcWeekday(today);
  const laterOffset = weekday <= 3 ? 2 : 3;
  const later = addDays(today, laterOffset);
  const weekend = nextWeekday(today, 6, false);
  const nextWeek = nextWeekday(today, 1, false);
  return [
    {
      id: "today",
      label: "Today",
      day: today,
      hint: formatWeekdayShort(today),
    },
    {
      id: "tomorrow",
      label: "Tomorrow",
      day: tomorrow,
      hint: formatWeekdayShort(tomorrow),
    },
    {
      id: "later",
      label: "Later this week",
      day: later,
      hint: `${formatWeekdayShort(later)} ${formatMonthDay(later)}`,
    },
    {
      id: "weekend",
      label: "This weekend",
      day: weekend,
      hint: `${formatWeekdayShort(weekend)} ${formatMonthDay(weekend)}`,
    },
    {
      id: "next-week",
      label: "Next week",
      day: nextWeek,
      hint: `${formatWeekdayShort(nextWeek)} ${formatMonthDay(nextWeek)}`,
    },
  ];
}

function parseOptionalTime(text: string): { rest: string; time?: string } {
  const match =
    /(?:^|\s)(?:at\s+)?(\d{1,2})(?::(\d{2}))?\s*(am|pm)(?=\s|$)|(?:^|\s)(?:at\s+)?([01]?\d|2[0-3]):([0-5]\d)(?=\s|$)/i.exec(
      text,
    );
  if (match === null) return { rest: text.trim() };
  const meridiem = match[3]?.toLowerCase();
  let hour = Number(match[1] ?? match[4]);
  const minute = Number(match[2] ?? match[5] ?? 0);
  if (minute > 59 || hour > 23) return { rest: text.trim() };
  if (meridiem !== undefined) {
    if (hour < 1 || hour > 12) return { rest: text.trim() };
    hour = (hour % 12) + (meridiem === "pm" ? 12 : 0);
  }
  const time = `${hour.toString().padStart(2, "0")}:${minute.toString().padStart(2, "0")}`;
  const rest =
    `${text.slice(0, match.index)} ${text.slice(match.index + match[0].length)}`.trim();
  return { rest, time };
}

function parseKeywordDay(
  normalized: string,
  today: CivilDay,
): CivilDay | undefined {
  if (isCivilDay(normalized)) return normalized;
  if (normalized === "today" || normalized === "tonight") return today;
  if (normalized === "tomorrow" || normalized === "tmr")
    return addDays(today, 1);
  if (normalized === "next week") return nextWeekday(today, 1, false);
  if (normalized === "this weekend" || normalized === "weekend")
    return nextWeekday(today, 6, false);
  if (normalized === "later this week")
    return addDays(today, utcWeekday(today) <= 3 ? 2 : 3);
  const nextPrefix = normalized.startsWith("next ");
  const weekdayToken = nextPrefix ? normalized.slice(5) : normalized;
  const weekdayIndex = WEEKDAYS.findIndex((names) =>
    names.includes(weekdayToken),
  );
  return weekdayIndex === -1
    ? undefined
    : nextWeekday(today, weekdayIndex, nextPrefix);
}

function parseMonthDay(
  normalized: string,
  today: CivilDay,
): CivilDay | undefined {
  const monthMatch = /^([a-z]{3,9})\s+(\d{1,2})(?:,?\s+(\d{4}))?$/iu.exec(
    normalized,
  );
  if (monthMatch === null) return undefined;
  const monthPrefix = monthMatch[1]?.slice(0, 3).toLowerCase() ?? "";
  const monthIndex = MONTHS.indexOf(monthPrefix);
  const dayNum = Number(monthMatch[2]);
  if (monthIndex === -1 || dayNum < 1 || dayNum > 31) return undefined;
  const baseYear =
    monthMatch[3] === undefined
      ? Number(today.slice(0, 4))
      : Number(monthMatch[3]);
  const month = (monthIndex + 1).toString().padStart(2, "0");
  const day = dayNum.toString().padStart(2, "0");
  const candidate = `${baseYear.toString()}-${month}-${day}`;
  if (!isCivilDay(candidate)) return undefined;
  if (monthMatch[3] === undefined && candidate < today) {
    const nextYear = `${(baseYear + 1).toString()}-${candidate.slice(5)}`;
    return isCivilDay(nextYear) ? nextYear : candidate;
  }
  return candidate;
}

export function parseNaturalDateInput(
  raw: string,
  today: CivilDay,
): { day: CivilDay; time?: string } | undefined {
  const { rest, time } = parseOptionalTime(raw.trim());
  const normalized = rest.toLowerCase().replaceAll(/\s+/gu, " ");
  if (normalized === "") {
    return time === undefined ? undefined : { day: today, time };
  }
  const day =
    parseKeywordDay(normalized, today) ?? parseMonthDay(normalized, today);
  if (day === undefined) return undefined;
  return time === undefined ? { day } : { day, time };
}

export type CalendarCell = {
  day: CivilDay;
  label: string;
  inMonth: boolean;
};

export function monthGrid(year: number, monthIndex: number): CalendarCell[] {
  const firstOfMonth = new Date(Date.UTC(year, monthIndex, 1));
  const leading = firstOfMonth.getUTCDay();
  const cells: CalendarCell[] = [];
  for (let index = 0; index < 42; index += 1) {
    const probe = new Date(Date.UTC(year, monthIndex, 1 - leading + index));
    const y = probe.getUTCFullYear();
    const m = probe.getUTCMonth();
    const d = probe.getUTCDate();
    const day = `${y.toString()}-${(m + 1).toString().padStart(2, "0")}-${d.toString().padStart(2, "0")}`;
    cells.push({ day, label: d.toString(), inMonth: m === monthIndex });
  }
  return cells;
}

export function formatMonthYear(year: number, monthIndex: number): string {
  return new Intl.DateTimeFormat("en-US", {
    month: "long",
    year: "numeric",
    timeZone: "UTC",
  }).format(new Date(Date.UTC(year, monthIndex, 1)));
}
