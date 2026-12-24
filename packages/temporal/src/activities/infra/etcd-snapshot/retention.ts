/**
 * Object keys carry the capture time and etcd revision, so retention and a
 * restore both work from a listing alone.
 */
export const SNAPSHOT_PREFIX = "torvalds/";
const KEY =
  /^torvalds\/(?<date>\d{4}-\d{2}-\d{2})T(?<h>\d{2})(?<m>\d{2})(?<s>\d{2})Z-r\d+\.db\.zst\.age$/u;

/** Snapshots older than this are deleted. */
export const RETENTION_DAYS = 14;
/** Always kept, however old: two days of six-hourly runs. */
export const MINIMUM_KEPT = 8;
/** A normal run expires one snapshot. More than this waits for the next run. */
export const MAXIMUM_DELETED_PER_RUN = 8;

export function snapshotKey(capturedAt: Date, revision: number): string {
  const stamp = capturedAt
    .toISOString()
    .replaceAll(":", "")
    .replace(/\.\d+Z$/u, "Z");
  return `${SNAPSHOT_PREFIX}${stamp}-r${String(revision)}.db.zst.age`;
}

function capturedAtMs(key: string): number | undefined {
  const groups = KEY.exec(key)?.groups;
  if (groups === undefined) return undefined;
  const time = Date.parse(
    `${groups["date"] ?? ""}T${groups["h"] ?? ""}:${groups["m"] ?? ""}:${groups["s"] ?? ""}Z`,
  );
  return Number.isNaN(time) ? undefined : time;
}

/**
 * The snapshots to delete, oldest first. Only keys this activity writes are
 * candidates, and an object exists only if its snapshot was verified before
 * upload. The newest ones stay even when every one is past the cutoff, so a
 * stalled schedule or a wrong clock cannot empty the bucket.
 */
export function expiredSnapshots(keys: readonly string[], now: Date): string[] {
  const cutoff = now.getTime() - RETENTION_DAYS * 24 * 60 * 60 * 1000;
  return keys
    .flatMap((key) => {
      const time = capturedAtMs(key);
      return time === undefined ? [] : [{ key, time }];
    })
    .toSorted((left, right) => right.time - left.time)
    .slice(MINIMUM_KEPT)
    .filter(({ time }) => time < cutoff)
    .toReversed()
    .slice(0, MAXIMUM_DELETED_PER_RUN)
    .map(({ key }) => key);
}
