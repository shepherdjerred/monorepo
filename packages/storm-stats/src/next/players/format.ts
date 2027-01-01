import {
  formatDecimal,
  formatInt,
  formatPacificDay,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

const HOUR_MS = 3_600_000;

/** Whole hours, with a decimal below ten so short visits don't read as none. */
export function formatPlayedHours(ms: number): string {
  const hours = ms / HOUR_MS;
  const tenths = Math.round(hours * 10) / 10;
  return tenths >= 10 || Number.isInteger(tenths)
    ? formatInt(tenths)
    : formatDecimal(tenths);
}

/** "Dec 30", with the year only when it isn't the year of `nowIso`. */
export function formatShortDay(iso: string, nowIso: string): string {
  const year = formatPacificDay(nowIso).slice(-4);
  return formatPacificDay(iso).replace(`, ${year}`, "");
}
