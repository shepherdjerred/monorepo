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
import type { AutoProviderChoice } from "./auto-provider.ts";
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
  /** Picks the provider when the lease asks for `"auto"`. Must not throw. */
  readonly resolveAutoProvider: () => Promise<AutoProviderChoice>;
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

/** The provider to launch, and how the timeline describes the choice. */
type ResolvedProvider = { readonly provider: string; readonly label: string };

async function resolveLeaseProvider(
  deps: DispatchDeps,
  requested: string,
): Promise<ResolvedProvider> {
  if (requested !== "auto") return { provider: requested, label: requested };
  const { provider, note } = await deps.resolveAutoProvider();
  return { provider, label: `auto -> ${provider}, ${note}` };
}

async function recordSpawn(
  deps: DispatchDeps,
  id: string,
  lease: DispatchLease,
  { provider, label }: ResolvedProvider,
): Promise<void> {
  const launchLabel = launchSpecLabel(provider, lease.modelTier, lease.effort);
  const body = `Spawned a commander session with ${deps.spawnerName} (provider ${label}; launch ${launchLabel}) from ${hostname()}. It must claim command before ${lease.leaseExpiresAt}; otherwise the lease lapses and another waiter may dispatch.`;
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
  const resolved = await resolveLeaseProvider(deps, lease.provider);
  const resolvedProvider = resolved.provider;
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
    deps.log(
      lease.provider === resolvedProvider
        ? `Won the dispatch lease for ${id}; spawned a ${resolvedProvider} commander session. It must claim before ${lease.leaseExpiresAt}.`
        : `Won the dispatch lease for ${id}; spawned a ${resolvedProvider} commander session (provider ${resolved.label}). It must claim before ${lease.leaseExpiresAt}.`,
    );
    await recordSpawn(deps, id, lease, resolved);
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
