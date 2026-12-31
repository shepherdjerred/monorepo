import { inWords } from "@shepherdjerred/storm-stats/shared/next/pages.ts";

const WHEN = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  dateStyle: "medium",
  timeStyle: "short",
});

/** A match's date and time, Pacific. */
export function formatWhen(iso: string): string {
  return WHEN.format(new Date(iso));
}

/** A length as a clock: 128000 is "2:08". */
export function formatClock(ms: number): string {
  const seconds = Math.round(ms / 1000);
  return `${String(Math.floor(seconds / 60))}:${String(seconds % 60).padStart(2, "0")}`;
}

/** A stored team, kind or result: "LAST_TEAM" is "Last team". */
export function stored(value: string): string {
  return inWords(value.toLowerCase());
}
