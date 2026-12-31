/** Times of the health page, in Pacific time. */

const FULL = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
});
const CLOCK = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  hour: "numeric",
});
const DAY = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
});

export function sampleTime(at: string | number): string {
  return `${FULL.format(new Date(at))} PT`;
}

/** A short axis label: the hour within a day, else the date. */
export function axisTime(at: number, span: number): string {
  return (span <= 36 * 3_600_000 ? CLOCK : DAY).format(at);
}
