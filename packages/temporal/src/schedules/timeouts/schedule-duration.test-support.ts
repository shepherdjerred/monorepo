import type { Duration } from "@temporalio/common";

export const ONE_MINUTE = 60 * 1000;
export const ONE_HOUR = 60 * ONE_MINUTE;

// Support the registry's duration strings, such as "5 minutes" and "3 hours".
// Temporal treats numbers as milliseconds.
export function durationToMs(d: Duration): number {
  if (typeof d === "number") return d;
  const duration: string = d;
  const match = /^(\d+)\s*(second|minute|hour|day)s?$/.exec(duration.trim());
  if (match === null) {
    throw new Error(`Unrecognized Temporal duration string: "${duration}"`);
  }
  const n = Number(match[1]);
  const unit = match[2];
  const multiplier =
    unit === "second"
      ? 1000
      : unit === "minute"
        ? ONE_MINUTE
        : unit === "hour"
          ? ONE_HOUR
          : 24 * ONE_HOUR;
  return n * multiplier;
}
