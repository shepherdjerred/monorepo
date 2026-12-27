import type { NormalizedEvent } from "#domain/normalize.ts";
import type { StormLandingDay } from "#infrastructure/repository.ts";
import { DAY_MS, formatDateInTimezone } from "#infrastructure/time-helpers.ts";

// The join hostname serves the Storm about page at its root. The campaign
// hostname also serves unrelated pages, so require an exact path there.
export const STORM_LANDING_ROUTES = [
  { site: "ts-mc", hostname: "ts-mc.net", path: "/" },
  { site: "landing-pages", hostname: "join.ts-mc.net", path: "/" },
  {
    site: "landing-pages",
    hostname: "join.ts-mc.net",
    path: "/the-storm/about/",
  },
  { site: "landing-pages", hostname: "public.ts-mc.net", path: "/the-storm/" },
  {
    site: "landing-pages",
    hostname: "public.ts-mc.net",
    path: "/the-storm/about/",
  },
] as const;

function isStormLandingEvent(row: NormalizedEvent): boolean {
  const copy =
    row.event === "storm_server_address_copied" &&
    row.properties["field"] === "address";
  if (!copy && row.event !== "$pageview") return false;
  // Current custom capture events omit the host and path. Only the dedicated
  // portal and explicitly tagged Storm landing pages can supply such copies.
  if (copy && row.host === null && row.pathname === null) {
    return (
      row.siteKey === "ts-mc" ||
      (row.siteKey === "landing-pages" &&
        row.properties["page_key"] === "the-storm")
    );
  }
  return STORM_LANDING_ROUTES.some(
    (route) =>
      route.site === row.siteKey &&
      route.hostname === row.host &&
      route.path === row.pathname,
  );
}

export function inMemoryStormLandingDays(
  events: readonly NormalizedEvent[],
  now: Date,
): StormLandingDay[] {
  const zone = "America/Los_Angeles";
  const first = Date.parse(formatDateInTimezone(now, zone)) - 89 * DAY_MS;
  const days = new Map<
    string,
    { day: string; visits: number; copies: number }
  >();
  for (const row of events) {
    if (
      row.stage !== "prod" ||
      row.source !== "web" ||
      row.occurredAt > now ||
      !isStormLandingEvent(row)
    )
      continue;
    const day = formatDateInTimezone(row.occurredAt, zone);
    if (Date.parse(day) < first) continue;
    const counts = days.get(day) ?? { day, visits: 0, copies: 0 };
    if (row.event === "$pageview") counts.visits++;
    else counts.copies++;
    days.set(day, counts);
  }
  return [...days.values()].sort((a, b) => a.day.localeCompare(b.day));
}
