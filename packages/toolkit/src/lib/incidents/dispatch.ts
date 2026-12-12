/**
 * Turning a won dispatch lease into a commander session: spawn it, record
 * the spawn on the timeline (never the token), or give the lease back when
 * the spawn fails so another agent can retry.
 */
import { hostname } from "node:os";
import type {
  ActorInput,
  TakeCommandResult,
} from "@shepherdjerred/incidents/contract";
import { defaultSnapshotsPath, type UsageSnapshot } from "#lib/brim/cache.ts";
import { PROVIDER_COMMANDS } from "#lib/brim/launch.ts";
import { rankSnapshots } from "#lib/brim/rank.ts";
import { incidentRefusal, type IncidentsApi } from "./client.ts";
import type { DispatchHandles } from "./dispatch-handles.ts";
import { commanderLaunchArgs, launchSpecLabel } from "./launch-spec.ts";
import {
  chooseIncidentBranch,
  spawnRequest,
  type RepoLocation,
  type Spawner,
  type WorktreeCollisionCheck,
} from "./spawn.ts";

/** Deterministic fallback when `provider` is `"auto"` and Brim has no usable quota data. */
export const AUTO_PROVIDER_FALLBACK = "antigravity";

/**
 * Providers preferred for commanders when they still have quota: Gemini
 * (antigravity), Claude, and Codex carry the flagship incident models.
 */
export const PREFERRED_PROVIDERS: readonly string[] = [
  "antigravity",
  "claude-code",
  "codex",
];
/** A preferred provider qualifies with at least this much budget remaining. */
export const PREFERRED_MIN_REMAINING_PERCENT = 20;
/** Any other provider needs at least this much remaining to be picked. */
export const OTHER_MIN_REMAINING_PERCENT = 50;

export type AutoProviderDeps = {
  readonly loadSnapshots?: () => Promise<readonly UsageSnapshot[]>;
  readonly nowMs?: () => number;
  readonly minFiveHourRemaining?: number;
  readonly fallback?: string;
};

/** Budget remaining for a ranked entry, from its budget or fallback window. */
function remainingPercent(entry: {
  readonly budgetUsed: number | null;
  readonly fallbackWindow: readonly [string, number] | null;
  readonly fiveHourUsed: number | null;
}): number | null {
  const used = entry.budgetUsed ?? entry.fallbackWindow?.[1] ?? null;
  if (used === null) return null;
  return 100 - Math.max(used, entry.fiveHourUsed ?? 0);
}

/**
 * Pick the Brim provider for `"auto"` incident dispatch. Preferred
 * providers (Gemini, Claude, Codex) qualify with at least
 * `PREFERRED_MIN_REMAINING_PERCENT` of their budget left; any other
 * provider needs `OTHER_MIN_REMAINING_PERCENT`. Within a class the most
 * remaining budget wins. When nothing qualifies, degrade to the
 * most-remaining available provider, then deterministically to the
 * fallback when Brim quota data is missing or unusable.
 */
export async function resolveAutoProvider(
  deps: AutoProviderDeps = {},
): Promise<string> {
  const fallback = deps.fallback ?? AUTO_PROVIDER_FALLBACK;
  let snapshots: readonly UsageSnapshot[];
  try {
    const load =
      deps.loadSnapshots ??
      (async () => {
        const { loadBrimRankingSnapshots } =
          await import("#lib/brim/shared.ts");
        return loadBrimRankingSnapshots(defaultSnapshotsPath(), false);
      });
    snapshots = await load();
  } catch {
    return fallback;
  }
  const ranked = rankSnapshots(snapshots, {
    ...(deps.minFiveHourRemaining === undefined
      ? {}
      : { minFiveHourRemaining: deps.minFiveHourRemaining }),
    ...(deps.nowMs === undefined ? {} : { nowMs: deps.nowMs() }),
  });
  const candidates = [...ranked.ranked, ...ranked.other]
    .filter(
      (entry) =>
        entry.available &&
        entry.provider in PROVIDER_COMMANDS &&
        (entry.budgetUsed === null || entry.budgetUsed < 100),
    )
    .flatMap((entry) => {
      const remaining = remainingPercent(entry);
      return remaining === null ? [] : [{ entry, remaining }];
    })
    .toSorted(
      (a, b) =>
        b.remaining - a.remaining ||
        PREFERRED_PROVIDERS.indexOf(a.entry.provider) -
          PREFERRED_PROVIDERS.indexOf(b.entry.provider),
    );
  const preferred = candidates.find(
    (candidate) =>
      PREFERRED_PROVIDERS.includes(candidate.entry.provider) &&
      candidate.remaining >= PREFERRED_MIN_REMAINING_PERCENT,
  );
  if (preferred !== undefined) return preferred.entry.provider;
  const other = candidates.find(
    (candidate) => candidate.remaining >= OTHER_MIN_REMAINING_PERCENT,
  );
  if (other !== undefined) return other.entry.provider;
  return candidates[0]?.entry.provider ?? fallback;
}

export type DispatchDeps = {
  readonly api: Pick<IncidentsApi, "byRef" | "postUpdate" | "releaseDispatch">;
  readonly actor: ActorInput;
  readonly spawner: Spawner;
  /** Name recorded on the timeline when a session is spawned. */
  readonly spawnerName: string;
  /** Optional Herdr machine override (`null` spawns on the local host). */
  readonly spawnMachine?: string | null | undefined;
  readonly repo: () => RepoLocation;
  /** Holds the token for the spawned session; the message carries only the handle. */
  readonly handles: DispatchHandles;
  /** The Hub this caller used, or null for the default; the spawned session must use it too. */
  readonly hubUrl: string | null;
  /** Progress for stderr. Never receives the dispatch token. */
  readonly log: (line: string) => void;
  readonly now: () => number;
  /** Optional resolver for `"auto"` provider selection (defaults to Brim ranking). */
  readonly resolveAutoProvider?: (() => Promise<string>) | undefined;
  /** Optional collision checker for incident worktree paths and branch refs. */
  readonly worktreeCheck?: WorktreeCollisionCheck | undefined;
};

export type DispatchLease = Extract<
  TakeCommandResult,
  { outcome: "dispatching" }
>;

export type DispatchAttempt = {
  readonly at: string;
  readonly outcome: "spawned" | "spawn-failed";
  readonly provider: string;
  /** Provider CLI args for the lease's model tier/effort (may be empty). */
  readonly agentArgs: readonly string[];
  readonly leaseExpiresAt: string;
  readonly error: string | null;
};

function message(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

function formatProvider(requested: string, resolved: string): string {
  return requested === resolved ? resolved : `${requested} -> ${resolved}`;
}

async function resolveLeaseProvider(
  deps: DispatchDeps,
  requested: string,
): Promise<string> {
  if (requested !== "auto") return requested;
  try {
    const resolved = await (
      deps.resolveAutoProvider ??
      (() => resolveAutoProvider({ nowMs: deps.now }))
    )();
    return resolved.trim() === "" ? AUTO_PROVIDER_FALLBACK : resolved;
  } catch (error) {
    deps.log(
      `Could not rank Brim providers for auto dispatch (${message(error)}); falling back to ${AUTO_PROVIDER_FALLBACK}.`,
    );
    return AUTO_PROVIDER_FALLBACK;
  }
}

async function recordSpawn(
  deps: DispatchDeps,
  id: string,
  lease: DispatchLease,
  resolvedProvider: string,
): Promise<void> {
  const providerLabel = formatProvider(lease.provider, resolvedProvider);
  const launchLabel = launchSpecLabel(
    resolvedProvider,
    lease.modelTier,
    lease.effort,
  );
  const body = `Spawned a commander session with ${deps.spawnerName} (provider ${providerLabel}; launch ${launchLabel}) from ${hostname()}. It must claim command before ${lease.leaseExpiresAt}; otherwise the lease lapses and another waiter may dispatch.`;
  for (let attempt = 1; attempt <= 3; attempt += 1) {
    try {
      const current = await deps.api.byRef(id);
      await deps.api.postUpdate({
        actor: deps.actor,
        ref: id,
        expectedRevision: current.revision,
        body,
      });
      return;
    } catch (error) {
      if (incidentRefusal(error)?.conflict?.code !== "stale-revision") {
        deps.log(
          `Could not record the spawn on ${id}'s timeline: ${message(error)}`,
        );
        return;
      }
    }
  }
}

/** Spawn the commander for a lease this caller won. Never throws for a failed spawn. */
export async function dispatchCommander(
  deps: DispatchDeps,
  id: string,
  lease: DispatchLease,
): Promise<DispatchAttempt> {
  const token = lease.dispatchToken;
  let error: string | null = null;
  let handle: string | null = null;
  const resolvedProvider = await resolveLeaseProvider(deps, lease.provider);
  const agentArgs = commanderLaunchArgs(
    resolvedProvider,
    lease.modelTier,
    lease.effort,
  );
  try {
    const detail = await deps.api.byRef(id);
    const repo = deps.repo();
    const branch = await chooseIncidentBranch(
      detail.identifier,
      repo,
      deps.worktreeCheck,
    );
    handle = await deps.handles.save(token);
    const request = spawnRequest(
      detail,
      {
        handle,
        leaseExpiresAt: lease.leaseExpiresAt,
        provider: resolvedProvider,
        machine: deps.spawnMachine,
        branch,
        agentArgs,
      },
      repo,
      deps.hubUrl,
    );
    const outcome = await deps.spawner(request);
    if (!outcome.ok) error = outcome.error;
  } catch (error_) {
    error = message(error_);
  }
  const attempt: DispatchAttempt = {
    at: new Date(deps.now()).toISOString(),
    outcome: error === null ? "spawned" : "spawn-failed",
    provider: resolvedProvider,
    agentArgs,
    leaseExpiresAt: lease.leaseExpiresAt,
    error,
  };
  if (attempt.error === null) {
    const providerLabel = formatProvider(lease.provider, resolvedProvider);
    deps.log(
      lease.provider === resolvedProvider
        ? `Won the dispatch lease for ${id}; spawned a ${resolvedProvider} commander session. It must claim before ${lease.leaseExpiresAt}.`
        : `Won the dispatch lease for ${id}; spawned a ${resolvedProvider} commander session (provider ${providerLabel}). It must claim before ${lease.leaseExpiresAt}.`,
    );
    await recordSpawn(deps, id, lease, resolvedProvider);
    return attempt;
  }
  if (handle !== null) await deps.handles.remove(handle);
  deps.log(
    `Spawning a commander for ${id} failed: ${attempt.error}. Releasing the lease so another agent can retry.`,
  );
  await deps.api.releaseDispatch({
    actor: deps.actor,
    ref: id,
    dispatchToken: token,
    reason: `Spawn failed: ${attempt.error}`.slice(0, 2000),
  });
  return attempt;
}
