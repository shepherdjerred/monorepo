export function normalizeProcessStart(value: string): string {
  return value.trim().replaceAll(/\s+/gu, " ");
}

export function processStartsMatch(left: string, right: string): boolean {
  const a = normalizeProcessStart(left);
  const b = normalizeProcessStart(right);
  if (a.length === 0 || b.length === 0) {
    return false;
  }
  if (a === b) {
    return true;
  }
  const aMs = parseAnyProcessStartMs(a);
  const bMs = parseAnyProcessStartMs(b);
  return aMs !== null && bMs !== null && Math.abs(aMs - bMs) <= 1000;
}

const LSTART_PATTERN =
  /^[A-Za-z]{3} ([A-Za-z]{3}) (\d{1,2}) (\d{2}):(\d{2}):(\d{2}) (\d{4})$/u;
const LSTART_MONTHS = [
  "jan",
  "feb",
  "mar",
  "apr",
  "may",
  "jun",
  "jul",
  "aug",
  "sep",
  "oct",
  "nov",
  "dec",
];
const WIN_CIM_DATE_PATTERN = /^\/Date\((\d+)\)\/$/u;
const ISO_TIMESTAMP_PATTERN =
  /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?(?:Z|[+-]\d{2}:\d{2})$/u;

/**
 * Epoch milliseconds for a `ps -o lstart=` value taken with `TZ=UTC LC_ALL=C`
 * (`Thu Nov 20 10:11:12 2026`), the form `OsProcessEntry.processStart` has on
 * POSIX hosts. `null` for anything else.
 */
export function parseProcessStartMs(value: string): number | null {
  const match = LSTART_PATTERN.exec(normalizeProcessStart(value));
  if (match === null) {
    return null;
  }
  const month = LSTART_MONTHS.indexOf((match[1] ?? "").toLowerCase());
  if (month === -1) {
    return null;
  }
  const [day, hour, minute, second, year] = match.slice(2).map(Number);
  const epochMs = Date.UTC(
    year ?? Number.NaN,
    month,
    day ?? Number.NaN,
    hour ?? Number.NaN,
    minute ?? Number.NaN,
    second ?? Number.NaN,
  );
  return Number.isFinite(epochMs) ? epochMs : null;
}

function parseAnyProcessStartMs(value: string): number | null {
  const lstart = parseProcessStartMs(value);
  if (lstart !== null) {
    return lstart;
  }
  const normalized = normalizeProcessStart(value);
  const winMatch = WIN_CIM_DATE_PATTERN.exec(normalized);
  if (winMatch?.[1] !== undefined) {
    const epochMs = Number(winMatch[1]);
    return Number.isFinite(epochMs) ? epochMs : null;
  }
  if (ISO_TIMESTAMP_PATTERN.test(normalized)) {
    const epochMs = Date.parse(normalized);
    return Number.isFinite(epochMs) ? epochMs : null;
  }
  return null;
}
