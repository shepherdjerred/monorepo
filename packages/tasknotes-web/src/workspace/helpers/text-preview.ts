import type { Task } from "@shepherdjerred/facet-protocol";
import {
  addDays,
  civilDayOfInstant,
  formatMonthDay,
  formatWeekdayShort,
  type CivilDay,
} from "#workspace/civil-day.ts";

export function stripMarkdown(source: string): string {
  if (source.trim() === "") return "";
  return source
    .replaceAll(/```[\s\S]*?```/gu, (block) =>
      block.replaceAll(/^```[^\n]*\n?|```$/gu, "").trim(),
    )
    .replaceAll(/!\[([^\]]*)\]\([^)]*\)/gu, "$1")
    .replaceAll(/\[([^\]]+)\]\([^)]*\)/gu, "$1")
    .replaceAll(/`([^`]+)`/gu, "$1")
    .replaceAll(/^\s*#{1,6}\s+/gmu, "")
    .replaceAll(/^\s*>\s?/gmu, "")
    .replaceAll(/^\s*[-*+]\s+\[[ x]\]\s+/gimu, "")
    .replaceAll(/^\s*[-*+]\s+/gmu, "")
    .replaceAll(/^\s*\d+\.\s+/gmu, "")
    .replaceAll(/^\s*(?:-{3,}|\*{3,}|_{3,})\s*$/gmu, "")
    .replaceAll(/(\*\*|__)(.*?)\1/gu, "$2")
    .replaceAll(/~~(.*?)~~/gu, "$1")
    .replaceAll(
      /(^|[\s(])([*_])(?=\S)(.*?)(?<=\S)\2(?=$|[\s).,!?:;])/gmu,
      "$1$3",
    )
    .replaceAll(/\s+/gu, " ")
    .trim();
}

export function formatDueTime(instant: string, timeZone: string): string {
  const date = new Date(instant);
  if (Number.isNaN(date.getTime())) return "";
  return new Intl.DateTimeFormat("en-US", {
    timeZone,
    hour: "numeric",
    minute: "2-digit",
  }).format(date);
}

export function formatCompletedDayHeading(
  day: CivilDay,
  current: CivilDay,
): string {
  if (day === current) return `Today · ${formatMonthDay(day)}`;
  if (day === addDays(current, -1)) return `Yesterday · ${formatMonthDay(day)}`;
  const sameYear = day.slice(0, 4) === current.slice(0, 4);
  const dateLabel = sameYear
    ? formatMonthDay(day)
    : `${formatMonthDay(day)}, ${day.slice(0, 4)}`;
  return `${formatWeekdayShort(day)}, ${dateLabel}`;
}

export type CompletedDayGroup = {
  day: CivilDay;
  heading: string;
  tasks: Task[];
};

export function groupCompletedByDay(
  tasks: readonly Task[],
  current: CivilDay,
  timeZone: string,
): CompletedDayGroup[] {
  const byDay = new Map<CivilDay, Task[]>();
  for (const task of tasks) {
    const timestamp = task.completed_at ?? task.updated_at;
    const day = civilDayOfInstant(timestamp, timeZone);
    const list = byDay.get(day);
    if (list === undefined) byDay.set(day, [task]);
    else list.push(task);
  }
  return [...byDay.entries()]
    .sort(([left], [right]) => (left < right ? 1 : left > right ? -1 : 0))
    .map(([day, items]) => ({
      day,
      heading: formatCompletedDayHeading(day, current),
      tasks: items,
    }));
}
