import { calendarDateInTimeZone } from "@scout-for-lol/data";

export function localCalendarDate(date: Date, timezone: string): string {
  return calendarDateInTimeZone(date, timezone);
}

export function comparePatchLabels(left: string, right: string): number {
  const leftPatch = patchParts(left);
  const rightPatch = patchParts(right);
  return (
    leftPatch.major - rightPatch.major || leftPatch.minor - rightPatch.minor
  );
}

function patchParts(label: string): { major: number; minor: number } {
  const groups = /^(?<major>\d+)\.(?<minor>\d+)$/u.exec(label)?.groups;
  if (groups === undefined) {
    throw new Error(`Invalid temporal patch bucket ${label}.`);
  }
  return { major: Number(groups["major"]), minor: Number(groups["minor"]) };
}
