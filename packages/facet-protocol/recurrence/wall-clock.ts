// Arithmetic uses a UTC surrogate for the task's local wall clock.
const DAY_MS = 24 * 60 * 60 * 1000;
const formatters = new Map<string, Intl.DateTimeFormat>();

export function localClock(instant: Date, zone: string): Date {
  let formatter = formatters.get(zone);
  if (formatter === undefined) {
    formatter = new Intl.DateTimeFormat("en-CA", {
      timeZone: zone,
      calendar: "iso8601",
      numberingSystem: "latn",
      year: "numeric",
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      second: "2-digit",
      hourCycle: "h23",
    });
    formatters.set(zone, formatter);
  }
  const parts = new Map(
    formatter
      .formatToParts(instant)
      .map(({ type, value }) => [type, Number(value)]),
  );
  return new Date(
    Date.UTC(
      Number(parts.get("year")),
      Number(parts.get("month")) - 1,
      Number(parts.get("day")),
      Number(parts.get("hour")),
      Number(parts.get("minute")),
      Number(parts.get("second")),
    ),
  );
}

export function resolveClock(clock: Date, zone: string): Date {
  const target = clock.getTime();
  const candidates = [target - DAY_MS, target + DAY_MS].map((sample) => {
    const offset = localClock(new Date(sample), zone).getTime() - sample;
    return target - offset;
  });
  // When clocks overlap, prefer the earlier exact instant. For a skipped
  // wall time, use the later instant so the clock moves forward over the gap.
  const exact = candidates.filter(
    (candidate) => localClock(new Date(candidate), zone).getTime() === target,
  );
  return new Date(
    exact.length > 0 ? Math.min(...exact) : Math.max(...candidates),
  );
}
