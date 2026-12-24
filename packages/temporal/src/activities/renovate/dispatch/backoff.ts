import type { DispatchRecord } from "#activities/renovate/store.ts";

const SCAN_INTERVAL_MS = 24 * 60 * 60 * 1000;
const MAX_WAIT_SCANS = 14;

/**
 * Wait 1, 2, 4, 8, then 14 daily scans. A new target version has a new ID, so
 * it starts without a wait.
 */
export function recordFailure(
  record: DispatchRecord,
  id: string,
  now: number,
): void {
  const failures = (record.value.failures ??= {});
  const count = (failures[id]?.count ?? 0) + 1;
  const scans = Math.min(2 ** (count - 1), MAX_WAIT_SCANS);
  // End half a scan early so that the scan after the wait is not missed.
  const wait = (scans - 0.5) * SCAN_INTERVAL_MS;
  failures[id] = { count, retryAt: new Date(now + wait).toISOString() };
}

export function isBackingOff(
  record: DispatchRecord,
  id: string,
  now: number,
): boolean {
  const failure = record.value.failures?.[id];
  return failure !== undefined && now < Date.parse(failure.retryAt);
}
