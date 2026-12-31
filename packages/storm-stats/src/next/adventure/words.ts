const WHEN = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const DATE = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
});

/** A moment, Pacific: "Dec 30, 9:39 PM". */
export function formatWhen(iso: string): string {
  return WHEN.format(new Date(iso));
}

/** A moment's Pacific date: "Dec 30". */
export function formatDate(iso: string): string {
  return DATE.format(new Date(iso));
}

const TIERS = ["I", "II", "III", "IV", "V"];

/** A tier or track level as the game writes it. */
export function roman(level: number): string {
  return TIERS[level - 1] ?? String(level);
}
