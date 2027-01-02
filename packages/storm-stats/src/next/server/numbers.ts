/** Numbers without a decimal that says nothing: "41%", "34", "17h". */
import {
  formatDecimal,
  formatHours,
  formatInt,
  formatPercent,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";

const whole = (text: string) => text.replace(/\.0(?!\d)/u, "");

export function percentText(value: number): string {
  return whole(formatPercent(value));
}

export function decimalText(value: number): string {
  return whole(formatDecimal(value));
}

/** A number of hours: a tenth only says something under ten. */
export function hourCount(hours: number): string {
  return hours >= 10 ? formatInt(hours) : decimalText(hours);
}

export function hoursText(hours: number): string {
  if (hours >= 10) return `${formatInt(hours)}h`;
  return whole(formatHours(hours));
}
