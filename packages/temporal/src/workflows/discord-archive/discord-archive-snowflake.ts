export function smallestSnowflake(ids: readonly string[]): string | undefined {
  return ids.toSorted((left, right) => {
    return left.length === right.length
      ? left.localeCompare(right)
      : left.length - right.length;
  })[0];
}

export function largestSnowflake(ids: readonly string[]): string | undefined {
  return ids.toSorted((left, right) => {
    return left.length === right.length
      ? right.localeCompare(left)
      : right.length - left.length;
  })[0];
}

export function snowflakeImmediatelyBefore(id: string): string {
  const value = BigInt(id);
  if (value === 0n) {
    throw new Error("Discord snowflake cannot be zero");
  }
  return String(value - 1n);
}

/** Orders numeric snowflake strings ascending without parsing them as numbers. */
export function compareSnowflakeIds(left: string, right: string): number {
  return left.length === right.length
    ? left.localeCompare(right)
    : left.length - right.length;
}

export function minSnowflake(
  current: string | undefined,
  candidate: string,
): string {
  return current === undefined || BigInt(candidate) < BigInt(current)
    ? candidate
    : current;
}

export function maxSnowflake(
  current: string | undefined,
  candidate: string,
): string {
  return current === undefined || BigInt(candidate) > BigInt(current)
    ? candidate
    : current;
}
