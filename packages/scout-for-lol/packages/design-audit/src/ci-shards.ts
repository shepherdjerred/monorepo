/** The complete audit is split into this many sequential Playwright shards. */
export const CI_SHARD_COUNT = 16;

export type CiShardPlan = {
  /** Total shards the case list is divided into (`--shard=N/count`). */
  readonly count: number;
  readonly first: number;
  readonly last: number;
};

type Environment = Readonly<Record<string, string | undefined>>;

function wholeNumber(name: string, value: string, maximum: number): number {
  const parsed = Number(value);
  if (!/^\d+$/u.test(value) || parsed < 1 || parsed > maximum) {
    throw new Error(
      `${name} must be an integer from 1 through ${maximum.toString()}, received ${value}`,
    );
  }
  return parsed;
}

/**
 * Which shards `scripts/run-ci.ts` runs.
 *
 * `SCOUT_DESIGN_AUDIT_SHARD_COUNT` divides the cases into fewer shards (the
 * pull-request subset uses 1, which is unsharded) and defaults to the
 * nightly's 16. `SCOUT_DESIGN_AUDIT_SHARDS=FIRST-LAST` runs only part of that
 * range, so a long audit can be split across machines or resumed after a
 * failed shard without re-running the passing ones.
 */
export function parseCiShardPlan(environment: Environment): CiShardPlan {
  const rawCount = environment["SCOUT_DESIGN_AUDIT_SHARD_COUNT"];
  const count =
    rawCount === undefined || rawCount === ""
      ? CI_SHARD_COUNT
      : wholeNumber("SCOUT_DESIGN_AUDIT_SHARD_COUNT", rawCount, CI_SHARD_COUNT);
  const range = environment["SCOUT_DESIGN_AUDIT_SHARDS"];
  if (range === undefined || range === "") {
    return { count, first: 1, last: count };
  }
  const match = /^(\d+)-(\d+)$/u.exec(range);
  const first = Number(match?.[1]);
  const last = Number(match?.[2]);
  if (match === null || first < 1 || last > count || first > last) {
    throw new Error(
      `SCOUT_DESIGN_AUDIT_SHARDS must be FIRST-LAST within 1-${count.toString()}, received ${range}`,
    );
  }
  return { count, first, last };
}
