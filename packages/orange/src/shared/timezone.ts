export const TIMEZONE_COOKIE_NAME = "orange-tz";

/** Validates an IANA timezone name, falling back to UTC if invalid or absent. */
export function sanitizeTimeZone(raw: string | null | undefined): string {
  if (raw === null || raw === undefined) return "UTC";
  const trimmed = raw.trim();
  if (trimmed.length === 0 || trimmed.length > 64) return "UTC";
  try {
    return new Intl.DateTimeFormat("en-CA", {
      timeZone: trimmed,
    }).resolvedOptions().timeZone;
  } catch {
    return "UTC";
  }
}

/** Formats a Date as a calendar `YYYY-MM-DD` string in the given IANA timezone. */
export function dayKeyInTimeZone(date: Date, timeZone: string): string {
  return new Intl.DateTimeFormat("en-CA", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
  }).format(date);
}
