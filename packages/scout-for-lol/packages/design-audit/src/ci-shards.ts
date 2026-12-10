/** The complete audit is split into this many sequential Playwright shards. */
export const CI_SHARD_COUNT = 16;

export type CiShardRange = {
  readonly first: number;
  readonly last: number;
};

/**
 * Which shards `scripts/run-ci.ts` runs. Absent means all of them; `3-5` runs
 * shards 3 through 5 so a long audit can be split across machines or resumed
 * after a failed shard without re-running the passing ones.
 */
export function parseCiShardRange(value: string | undefined): CiShardRange {
  if (value === undefined || value === "") {
    return { first: 1, last: CI_SHARD_COUNT };
  }
  const match = /^(\d+)-(\d+)$/u.exec(value);
  const first = Number(match?.[1]);
  const last = Number(match?.[2]);
  if (match === null || first < 1 || last > CI_SHARD_COUNT || first > last) {
    throw new Error(
      `SCOUT_DESIGN_AUDIT_SHARDS must be FIRST-LAST within 1-${CI_SHARD_COUNT.toString()}, received ${value}`,
    );
  }
  return { first, last };
}
