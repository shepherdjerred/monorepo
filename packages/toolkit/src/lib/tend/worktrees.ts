import os from "node:os";
import path from "node:path";
import { normalizeMachineId } from "@shepherdjerred/agent-identity/detect";
import { createAgentsClient } from "#lib/agent/client-config.ts";
import { collectHcTerminals } from "./liveness.ts";
import {
  canonicalizeExistingPath,
  DEFAULT_WORKTREE_MIN_AGE_MS,
  isPathInside,
} from "./paths.ts";
import {
  defaultCommandRunner,
  isProcessAliveByKillZero,
  readSingleProcessStart,
} from "./process-probe.ts";
import type {
  ClassifiedLease,
  CommandRunner,
  LivenessSnapshot,
  SurfaceSweepResult,
  TendActionOutcome,
  TendCandidate,
  TendDecision,
} from "./types.ts";
import {
  applyWorktreeRemoval,
  findUnknownWorktreeDirectories,
  pruneRepoWorktreeMetadataAndDirs,
} from "./worktrees-apply.ts";
import {
  discoverGitRepositories,
  mapWithConcurrency,
} from "./worktrees/discover.ts";
import { batchReadCommitEpochs } from "./worktrees/activity.ts";
import {
  parsePorcelainWorktrees,
  resolveDefaultBranch,
  withoutInheritedGitContext,
  type WorktreePorcelainEntry,
} from "./worktrees-git.ts";
import {
  collectWorktreeHoldSources,
  fetchRepoPullRequests,
  inspectWorktree,
  type RepoSweepContext,
  type WorktreeInspection,
} from "./worktrees-inspect.ts";
import type { WorktreeDecision } from "./worktrees-policy.ts";

export type SweepWorktreesOptions = {
  readonly liveness: LivenessSnapshot;
  readonly leases?: readonly ClassifiedLease[] | undefined;
  readonly runner?: CommandRunner | undefined;
  readonly apply: boolean;
  readonly worktreeMinAgeMs?: number | undefined;
  readonly gitDirs?: readonly string[] | undefined;
  readonly homeDir?: string | undefined;
  readonly selfCwd?: string | undefined;
  readonly checkPullRequests?: boolean | undefined;
  readonly includeClosedPrs?: boolean | undefined;
  readonly nowMs?: number | undefined;
  /** Liveness of the pid named in a Claude-agent worktree lock. */
  readonly isPidAlive?: ((pid: number) => boolean) | undefined;
  /**
   * Best-effort callback invoked after a worktree is removed. Defaults to
   * notifying `packages/agents` (`worktrees.markRemoved`) on live runs.
   */
  readonly onWorktreeRemoved?:
    | ((input: {
        readonly machineId: string;
        readonly path: string;
      }) => Promise<void>)
    | null
    | undefined;
};

type RepoSweepResult = {
  readonly inspected: number;
  readonly candidates: TendCandidate[];
  readonly actions: TendActionOutcome[];
  readonly decisions: TendDecision[];
  readonly warnings: string[];
};

function toCandidate(
  wt: WorktreePorcelainEntry,
  decision: WorktreeDecision,
  ctx: RepoSweepContext,
): TendCandidate {
  if (decision.action === "prune-metadata") {
    return {
      id: `worktree-prunable:${wt.path}`,
      surface: "worktrees",
      kind: "worktree-metadata",
      target: wt.path,
      reason: decision.reason,
    };
  }
  return {
    id: `worktree:${wt.path}`,
    surface: "worktrees",
    kind: wt.detached ? "detached-worktree" : "branch-worktree",
    target: wt.path,
    reason: decision.reason,
    ...(decision.idleMs === undefined
      ? {}
      : { ageSeconds: Math.floor(decision.idleMs / 1000) }),
    metadata: {
      repo: ctx.repoPath,
      ...(wt.branch === undefined ? {} : { branch: wt.branch }),
      locked: wt.locked,
      preserve: decision.preserve.join(","),
      deleteBranch: decision.deleteBranch,
    },
  };
}

/**
 * A reason to leave a removable worktree alone that only shows up now: a
 * Herdr terminal opened in it after the liveness snapshot, or Herdr can no
 * longer be asked.
 */
async function recheckLiveTerminals(
  wt: WorktreePorcelainEntry,
  ctx: RepoSweepContext,
): Promise<{ readonly category: string; readonly reason: string } | null> {
  const terminals = await ctx.listLiveTerminals();
  if (terminals === null) {
    return {
      category: "Herdr sessions unknown",
      reason:
        "hc ls --json failed before removal; live Herdr sessions cannot be seen",
    };
  }
  const canonicalWt = await canonicalizeExistingPath(wt.path, ctx.platform);
  for (const terminal of terminals) {
    for (const cwd of [terminal.cwd, terminal.foregroundCwd]) {
      if (cwd !== undefined && isPathInside(cwd, canonicalWt, ctx.platform)) {
        return {
          category: "live Herdr terminal",
          reason: `live Herdr terminal appeared during the sweep: ${cwd}`,
        };
      }
    }
  }
  return null;
}

/** Act on one candidate and say what became of the worktree. */
async function actOnCandidate(
  wt: WorktreePorcelainEntry,
  inspection: WorktreeInspection,
  candidate: TendCandidate,
  ctx: RepoSweepContext,
): Promise<{
  readonly action: TendActionOutcome;
  readonly decision: TendDecision;
}> {
  const { decision } = inspection;
  const record: TendDecision = {
    target: wt.path,
    action: decision.action,
    category: decision.category,
    reason: decision.reason,
  };
  if (!ctx.apply) {
    return { action: { candidate, status: "planned" }, decision: record };
  }
  if (decision.action === "prune-metadata") {
    // Reported as removed once `git worktree prune` has run and the entry is
    // seen to be gone; see `confirmPrunedMetadata`.
    return { action: { candidate, status: "removed" }, decision: record };
  }
  if (inspection.gitDir === undefined) {
    throw new Error(`No git dir was resolved for removable ${wt.path}`);
  }
  const held = await recheckLiveTerminals(wt, ctx);
  if (held !== null) {
    return {
      action: { candidate, status: "skipped", detail: held.reason },
      decision: { target: wt.path, action: "keep", ...held },
    };
  }
  const outcome = await applyWorktreeRemoval({
    repoPath: ctx.repoPath,
    wt,
    gitDir: inspection.gitDir,
    decision,
    runner: ctx.runner,
    nowMs: ctx.nowMs,
    platform: ctx.platform,
  });
  if (outcome.status === "removed" && ctx.onWorktreeRemoved !== undefined) {
    await ctx.onWorktreeRemoved(wt.path).catch(() => {
      // Best-effort registry notification.
    });
  }
  return {
    action: {
      candidate,
      status: outcome.status,
      ...(outcome.detail === undefined ? {} : { detail: outcome.detail }),
    },
    decision:
      outcome.status === "removed"
        ? record
        : {
            target: wt.path,
            action: "keep",
            category:
              outcome.status === "skipped"
                ? "changed during the sweep"
                : "removal failed",
            reason: outcome.detail ?? "removal failed",
          },
  };
}

/**
 * `git worktree prune` decides what it drops. A metadata entry is only
 * reported as removed if the list no longer has it afterwards.
 */
async function confirmPrunedMetadata(
  ctx: RepoSweepContext,
  result: RepoSweepResult,
): Promise<void> {
  if (
    !result.actions.some(
      (action) => action.candidate.kind === "worktree-metadata",
    )
  ) {
    return;
  }
  const listRes = await ctx.runner(["git", "worktree", "list", "--porcelain"], {
    cwd: ctx.repoPath,
    timeoutMs: 5000,
  });
  const remaining =
    listRes.exitCode === 0
      ? new Set(parsePorcelainWorktrees(listRes.stdout).map((wt) => wt.path))
      : null;
  for (const [index, action] of result.actions.entries()) {
    const { candidate } = action;
    if (
      candidate.kind !== "worktree-metadata" ||
      remaining?.has(candidate.target) === false
    ) {
      if (
        candidate.kind === "worktree-metadata" &&
        remaining?.has(candidate.target) === false &&
        ctx.onWorktreeRemoved !== undefined
      ) {
        await ctx.onWorktreeRemoved(candidate.target).catch(() => {
          // Best-effort registry notification.
        });
      }
      continue;
    }
    const detail =
      remaining === null
        ? "git worktree list failed after pruning, so removal is unconfirmed"
        : "git worktree prune kept this entry";
    result.actions[index] = { candidate, status: "failed", detail };
    const decisionIndex = result.decisions.findIndex(
      (decision) => decision.target === candidate.target,
    );
    result.decisions[decisionIndex] = {
      target: candidate.target,
      action: "keep",
      category: "removal failed",
      reason: detail,
    };
  }
}

const WORKTREE_INSPECT_CONCURRENCY = 16;

async function sweepRepositoryWorktrees(
  ctx: RepoSweepContext,
): Promise<RepoSweepResult> {
  const result: RepoSweepResult = {
    inspected: 0,
    candidates: [],
    actions: [],
    decisions: [],
    warnings: [],
  };
  const listRes = await ctx.runner(["git", "worktree", "list", "--porcelain"], {
    cwd: ctx.repoPath,
    timeoutMs: 5000,
  });
  if (listRes.exitCode !== 0) {
    result.warnings.push(`git worktree list failed in ${ctx.repoPath}`);
    return result;
  }

  const nonMain = parsePorcelainWorktrees(listRes.stdout).slice(1);
  for (const unknownDir of await findUnknownWorktreeDirectories(ctx, nonMain)) {
    result.warnings.push(`Not a git worktree, left in place: ${unknownDir}`);
  }
  if (nonMain.length === 0) {
    return result;
  }

  const defaultBranch = await resolveDefaultBranch(ctx.repoPath, ctx.runner);
  if (defaultBranch === null) {
    result.warnings.push(
      `Skipping ${ctx.repoPath}: could not determine origin default branch`,
    );
    for (const wt of nonMain) {
      result.decisions.push({
        target: wt.path,
        action: "keep",
        category: "default branch unknown",
        reason:
          "the repository's origin default branch could not be determined",
      });
    }
    return { ...result, inspected: nonMain.length };
  }

  const [prs, commitEpochsBySha] = await Promise.all([
    fetchRepoPullRequests(ctx, nonMain, result.warnings),
    batchReadCommitEpochs(
      ctx.repoPath,
      nonMain.map((wt) => wt.headSha),
      ctx.runner,
    ),
  ]);
  const repoCtx: RepoSweepContext = { ...ctx, commitEpochsBySha };

  const inspections = await mapWithConcurrency(
    nonMain,
    WORKTREE_INSPECT_CONCURRENCY,
    (wt) => inspectWorktree(wt, defaultBranch, prs, repoCtx),
  );

  for (const [index, wt] of nonMain.entries()) {
    const inspection = inspections[index];
    if (inspection === undefined) {
      continue;
    }
    const { decision } = inspection;
    if (decision.action === "keep") {
      result.decisions.push({
        target: wt.path,
        action: "keep",
        category: decision.category,
        reason: decision.reason,
      });
      continue;
    }
    const candidate = toCandidate(wt, decision, ctx);
    const acted = await actOnCandidate(wt, inspection, candidate, ctx);
    result.candidates.push(candidate);
    result.actions.push(acted.action);
    result.decisions.push(acted.decision);
  }

  if (ctx.apply) {
    await pruneRepoWorktreeMetadataAndDirs(ctx);
    await confirmPrunedMetadata(ctx, result);
  }

  return { ...result, inspected: nonMain.length };
}

function resolveMachineId(): string {
  const envMachineId = Bun.env["AGENT_MACHINE_ID"]?.trim();
  if (envMachineId !== undefined && envMachineId.length > 0)
    return envMachineId;
  try {
    return normalizeMachineId(os.hostname());
  } catch {
    return "unknown";
  }
}

function buildWorktreeRemovedHook(
  options: SweepWorktreesOptions,
): ((wtPath: string) => Promise<void>) | undefined {
  const customHook = options.onWorktreeRemoved;
  if (customHook === null) return undefined;
  const machineId = resolveMachineId();
  if (customHook !== undefined) {
    return (wtPath) => customHook({ machineId, path: wtPath });
  }
  const isLiveRun =
    options.runner === undefined || options.runner === defaultCommandRunner;
  if (!isLiveRun) return undefined;
  return async (wtPath) => {
    const client = await createAgentsClient({ timeoutMs: 2000 });
    await client.markWorktreeRemoved(
      { machineId, path: wtPath },
      { timeoutMs: 2000 },
    );
  };
}

export async function sweepWorktrees(
  options: SweepWorktreesOptions,
): Promise<SurfaceSweepResult> {
  // Without `hc ls` a live Herdr session is invisible, and a worktree that is
  // in use would look idle.
  const heldReason =
    options.liveness.holdSurfaces.get("worktrees") ??
    (options.liveness.hcAvailable
      ? undefined
      : "hc ls --json unavailable; live Herdr sessions cannot be seen");
  if (heldReason !== undefined) {
    return {
      surface: "worktrees",
      heldReason,
      inspectedCount: 0,
      candidates: [],
      actions: [],
      decisions: [],
      warnings: [],
    };
  }

  const runner = withoutInheritedGitContext(
    options.runner ?? defaultCommandRunner,
  );
  const homeDir = options.homeDir ?? Bun.env["HOME"] ?? os.homedir();
  const defaultGitDirs =
    options.liveness.platform === "win32"
      ? [path.join(homeDir, "git"), path.join(homeDir, "Git")]
      : [path.join(homeDir, "git")];
  const gitDirs = options.gitDirs ?? defaultGitDirs;
  const { processes, platform, localHostAliases } = options.liveness;
  const probePid = options.isPidAlive ?? isProcessAliveByKillZero;
  const listLiveTerminals = async () => {
    const live = await collectHcTerminals({
      runner,
      homeDir,
      platform,
      localAliases: localHostAliases,
    });
    return live.available ? live.terminals : null;
  };
  const holds = collectWorktreeHoldSources(
    options.liveness,
    options.leases ?? [],
    options.selfCwd ?? process.cwd(),
  );

  const repos = await discoverGitRepositories({
    gitDirs,
    platform: options.liveness.platform,
  });

  let inspectedCount = 0;
  const candidates: TendCandidate[] = [];
  const actions: TendActionOutcome[] = [];
  const decisions: TendDecision[] = [];
  const warnings: string[] = [];

  const onWorktreeRemoved = buildWorktreeRemovedHook(options);

  const makeRepoContext = (repoPath: string): RepoSweepContext => ({
    repoPath,
    holds,
    platform: options.liveness.platform,
    runner,
    apply: options.apply,
    worktreeMinAgeMs: options.worktreeMinAgeMs ?? DEFAULT_WORKTREE_MIN_AGE_MS,
    checkPullRequests: options.checkPullRequests ?? true,
    includeClosedPrs: options.includeClosedPrs ?? false,
    nowMs: options.nowMs ?? Date.now(),
    homeDir,
    isPidAlive: (pid) => processes.has(pid) || probePid(pid),
    processStartOf: (pid) => processes.get(pid)?.processStart,
    readProcessStart: (pid) =>
      readSingleProcessStart(pid, { runner, platform }),
    listLiveTerminals,
    ...(onWorktreeRemoved === undefined ? {} : { onWorktreeRemoved }),
  });

  const repoSweeps = options.apply
    ? await (async () => {
        const results: RepoSweepResult[] = [];
        for (const repoPath of repos) {
          results.push(
            await sweepRepositoryWorktrees(makeRepoContext(repoPath)),
          );
        }
        return results;
      })()
    : await Promise.all(
        repos.map((repoPath) =>
          sweepRepositoryWorktrees(makeRepoContext(repoPath)),
        ),
      );

  for (const repoSweep of repoSweeps) {
    inspectedCount += repoSweep.inspected;
    candidates.push(...repoSweep.candidates);
    actions.push(...repoSweep.actions);
    decisions.push(...repoSweep.decisions);
    warnings.push(...repoSweep.warnings);
  }

  return {
    surface: "worktrees",
    inspectedCount,
    candidates,
    actions,
    decisions,
    warnings,
  };
}
