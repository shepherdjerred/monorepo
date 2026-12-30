import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { FlagsDeploymentSnapshotSchema } from "@shepherdjerred/feature-flags/flags-drift.ts";

export class SnapshotUnavailableError extends Error {}

/** A Flags answer that breaks the snapshot contract; never availability. */
export class SnapshotContractError extends Error {}

export type FlagsSnapshot = {
  readonly revision: number;
  readonly flags: readonly FlagValue[];
};

export function parseSnapshotBody(
  raw: unknown,
  expectedDeployment: string,
): FlagsSnapshot {
  const parsed = FlagsDeploymentSnapshotSchema.parse(raw);
  if (parsed.deployment !== expectedDeployment) {
    throw new Error(
      `flags snapshot deployment "${parsed.deployment}" does not match configured deployment "${expectedDeployment}"`,
    );
  }
  const seen = new Set<string>();
  for (const flag of parsed.flags) {
    if (seen.has(flag.key)) {
      throw new Error(`duplicate flag key in snapshot: ${flag.key}`);
    }
    seen.add(flag.key);
  }
  return { revision: parsed.revision, flags: parsed.flags };
}

export async function settleRefresh(
  task: Promise<unknown> | undefined,
): Promise<void> {
  try {
    await task;
  } catch {
    // The refresh owner records the failure; later requests can still recover.
  }
}

export async function observeCompletion(
  task: Promise<unknown>,
  cleanup: () => void,
): Promise<void> {
  try {
    await settleRefresh(task);
  } finally {
    cleanup();
  }
}

export function isSnapshotWithinMaxAge(
  lastSuccessfulRefreshMs: number | undefined,
  maxAgeMs: number | undefined,
): boolean {
  if (
    lastSuccessfulRefreshMs === undefined ||
    maxAgeMs === undefined ||
    maxAgeMs <= 0
  ) {
    return false;
  }
  const elapsed = Date.now() - lastSuccessfulRefreshMs;
  return elapsed >= 0 && elapsed < maxAgeMs;
}

export function createFreshSnapshotGate(
  runRefresh: () => Promise<void>,
): () => Promise<boolean> {
  let inFlight: Promise<boolean> | undefined;
  return () => {
    if (inFlight !== undefined) return inFlight;
    const refresh = (async () => {
      try {
        await runRefresh();
        return true;
      } catch (error) {
        if (error instanceof SnapshotUnavailableError) return false;
        throw error;
      }
    })();
    inFlight = refresh;
    void observeCompletion(refresh, () => {
      if (inFlight === refresh) inFlight = undefined;
    });
    return refresh;
  };
}
