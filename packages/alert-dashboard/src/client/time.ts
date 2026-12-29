import { Temporal } from "@js-temporal/polyfill";

export function formatInstant(value: string | null): string {
  return value === null
    ? "—"
    : Temporal.Instant.from(value)
        .toZonedDateTimeISO(Temporal.Now.timeZoneId())
        .toLocaleString(undefined, {
          dateStyle: "medium",
          timeStyle: "medium",
        });
}

/** The local time of day, such as "01:47". */
export function clockTime(epochMs: number): string {
  return Temporal.Instant.fromEpochMilliseconds(epochMs)
    .toZonedDateTimeISO(Temporal.Now.timeZoneId())
    .toPlainTime()
    .toString({ smallestUnit: "minute" });
}

export function age(value: string | null): string {
  if (value === null) return "never";
  const seconds = Math.max(
    0,
    Math.floor(
      Temporal.Now.instant()
        .since(Temporal.Instant.from(value))
        .total({ unit: "seconds" }),
    ),
  );
  if (seconds < 60) return `${String(seconds)}s ago`;
  if (seconds < 3600) return `${String(Math.floor(seconds / 60))}m ago`;
  return seconds < 86_400
    ? `${String(Math.floor(seconds / 3600))}h ago`
    : `${String(Math.floor(seconds / 86_400))}d ago`;
}
