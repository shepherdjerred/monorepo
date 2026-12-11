import { Context } from "@temporalio/activity";
import {
  isRenovateUpdateEligible,
  type RankedRenovateUpdate,
} from "@shepherdjerred/ops-model/renovate-ranking.ts";
import {
  createScratchWorkspace,
  isolatedRemediationCommandEnv,
} from "#activities/remediation/codex-pr-remediation-git.ts";
import { createRemediationActivitySignal } from "#activities/remediation/codex-pr-remediation-publish.ts";
import { runRemediationCodexTurn } from "#activities/remediation/codex-pr-remediation.ts";
import {
  runCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import { runCodexAgentTurn } from "#lib/agent-runner/codex.ts";
import { providerSubprocessUid } from "#shared/agent/agent-subprocess-identity.ts";
import {
  choicePrompt,
  MAX_OFFERED_CANDIDATES,
  parseAgentChoice,
  type BundleEnrichment,
} from "./bundle-choice.ts";
import { expectedPinFile, targetsByFile } from "./bundle-pins.ts";
import { hasManualOnlyTarget } from "./manual-only.ts";
import {
  canBundleTogether,
  candidateReservedPaths,
  requiredUpgradeProof,
} from "./bundle-policy.ts";
import {
  inspectProposedRenovateBundle,
  readCommittedPinFile,
  verifyPreparedRenovateBundle,
  type PreparedBundleEvidence,
  type ProposedBundleEvidence,
} from "./bundle-verify.ts";
import { missingVerification } from "./bundle-verification-plan.ts";

const CALL_SITE = "renovate-bundle";
const REPO_URL = "https://github.com/shepherdjerred/monorepo.git";
const HEARTBEAT_INTERVAL_MS = 10_000;

type BundleSelection = {
  baseSha: string;
  candidates: RankedRenovateUpdate[];
  candidateIds: string[];
};

export type VerifiedRenovateBundle = PreparedBundleEvidence &
  BundleSelection & {
    signal: AbortSignal;
  };

export type RenovateBundlePublication =
  | { status: "published"; prUrl: string; prNumber: number; headSha: string }
  | { status: "queued"; reason: string };

export type RenovateBundleDisposition = {
  id: string;
  status: "blocked" | "oversized" | "stale" | "failed" | "reserved";
  reason: string;
};

export type RenovateBundleResult = {
  candidateIds: string[];
  attemptedCandidateIds: string[];
  dispositions: RenovateBundleDisposition[];
  publication?: RenovateBundlePublication;
};

export type RenovateBundleInput = {
  candidates: readonly RankedRenovateUpdate[];
  reservedPaths?: readonly string[];
  rankedBaseSha?: string;
  enrichmentByCandidate?: BundleEnrichment;
};

type PublishBundle = (
  bundle: VerifiedRenovateBundle,
) => Promise<RenovateBundlePublication>;

type BundleDependencies = {
  commandRunner?: GitCommandRunner;
  createWorkspace?: typeof createScratchWorkspace;
  cloneRepo?: (
    repoDir: string,
    context: { signal: AbortSignal; tempDir: string },
  ) => Promise<void>;
  runBundleTurn?: (input: {
    repoDir: string;
    prompt: string;
    signal: AbortSignal;
  }) => Promise<string | undefined>;
  which?: (command: string) => string | null;
  now?: () => number;
  env?: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
};

function defaultHeartbeat(): void {
  try {
    Context.current().heartbeat({ phase: CALL_SITE });
  } catch {
    // Unit tests can call the executor outside a Temporal Activity.
  }
}

type BundleAttempt<E extends ProposedBundleEvidence> = {
  result: RenovateBundleResult;
  bundle?: E & BundleSelection;
  retryAnchor?: RankedRenovateUpdate;
};

type BundlePreparation<E extends ProposedBundleEvidence> = (
  input: Parameters<typeof verifyPreparedRenovateBundle>[0],
) => Promise<E>;

function resultFor(
  dispositions: RenovateBundleDisposition[],
  candidateIds: string[] = [],
): RenovateBundleResult {
  return {
    candidateIds,
    dispositions,
    attemptedCandidateIds: [
      ...new Set([
        ...dispositions
          .filter(({ status }) => status !== "reserved")
          .map(({ id }) => id),
        ...candidateIds,
      ]),
    ],
  };
}

async function checkRankingPolicy(
  input: RenovateBundleInput,
  repoDir: string,
  baseSha: string,
  commandRunner: GitCommandRunner,
): Promise<boolean> {
  const rankedBase = input.rankedBaseSha;
  if (rankedBase === undefined || rankedBase === baseSha) return true;
  if (!/^[0-9a-f]{40}$/u.test(rankedBase))
    throw new Error("Invalid ranked Renovate base commit.");
  await commandRunner(
    ["git", "fetch", "--depth", "1", "--no-tags", "origin", rankedBase],
    {
      cwd: repoDir,
      redactOutput: true,
      operation: "renovate-ranking-base-fetch",
    },
  );
  const readConfig = (sha: string) =>
    commandRunner(["git", "show", `${sha}:renovate.json`], {
      cwd: repoDir,
      trimStdout: false,
    });
  const [rankedPolicy, livePolicy] = await Promise.all([
    readConfig(rankedBase),
    readConfig(baseSha),
  ]);
  return rankedPolicy === livePolicy;
}

async function collectOfferedCandidates(input: {
  candidatePool: readonly RankedRenovateUpdate[];
  reservedPaths: ReadonlySet<string>;
  repo: Parameters<typeof readCommittedPinFile>[0];
  which: (command: string) => string | null;
  dispositions: RenovateBundleDisposition[];
}): Promise<RankedRenovateUpdate[]> {
  const offered: RankedRenovateUpdate[] = [];
  const committedFiles = new Map<string, Promise<string>>();
  for (const candidate of input.candidatePool) {
    if (offered.some((other) => !canBundleTogether(other, candidate))) continue;
    const reserved = candidateReservedPaths(candidate, input.repo.trackedPaths);
    if ([...reserved].some((path) => input.reservedPaths.has(path))) {
      input.dispositions.push({
        id: candidate.id,
        status: "reserved",
        reason:
          "An open PR already touches a dependency file or lockfile required by this update.",
      });
      continue;
    }

    const proof =
      candidate.targets
        .map((target) => requiredUpgradeProof(target))
        .find((reason) => reason !== undefined) ??
      missingVerification(input.repo, candidate, input.which);
    if (proof !== undefined) {
      input.dispositions.push({
        id: candidate.id,
        status: "blocked",
        reason: proof,
      });
      continue;
    }

    const staleFile = await unrecognizedPin(
      candidate,
      input.repo,
      committedFiles,
    );
    if (staleFile !== undefined) {
      input.dispositions.push({
        id: candidate.id,
        status: "stale",
        reason: `The ranked pin could not be located unambiguously on current main in ${staleFile}.`,
      });
      continue;
    }
    offered.push(candidate);
    if (offered.length === MAX_OFFERED_CANDIDATES) break;
  }
  return offered;
}

async function unrecognizedPin(
  candidate: RankedRenovateUpdate,
  repo: Parameters<typeof readCommittedPinFile>[0],
  committedFiles: Map<string, Promise<string>>,
): Promise<string | undefined> {
  for (const [file, fileTargets] of targetsByFile(candidate.targets)) {
    if (!repo.trackedPaths.has(file)) return file;
    let content = committedFiles.get(file);
    if (content === undefined) {
      content = readCommittedPinFile(repo, file);
      committedFiles.set(file, content);
    }
    if (expectedPinFile(file, await content, fileTargets) === undefined)
      return file;
  }
  return undefined;
}

async function tryBundle<E extends ProposedBundleEvidence>(
  input: RenovateBundleInput,
  options: {
    signal: AbortSignal;
    deps: BundleDependencies;
    prepare: BundlePreparation<E>;
  },
): Promise<BundleAttempt<E>> {
  const { signal, deps, prepare } = options;
  const now = (deps.now ?? Date.now)();
  const candidatePool = input.candidates.filter(
    (candidate) =>
      isRenovateUpdateEligible(candidate, now) &&
      !hasManualOnlyTarget(candidate),
  );
  const reservedPaths = new Set(input.reservedPaths);
  const dispositions: RenovateBundleDisposition[] = [];
  if (candidatePool.length === 0) return { result: resultFor(dispositions) };
  const workspace = await (deps.createWorkspace ?? createScratchWorkspace)(
    CALL_SITE,
  );
  const sourceEnv = deps.env ?? Bun.env;
  const baseRunner = deps.commandRunner ?? runCommand;
  const commandRunner: GitCommandRunner = (args, commandOptions) =>
    baseRunner(args, {
      ...commandOptions,
      signal,
      env: isolatedRemediationCommandEnv(
        { GIT_TERMINAL_PROMPT: "0", ...commandOptions.env },
        sourceEnv,
      ),
    });
  const runTurn =
    deps.runBundleTurn ??
    (async (turn) => {
      const outcome = await runRemediationCodexTurn({
        ...turn,
        callSite: CALL_SITE,
        failureTypePrefix: "RenovateBundle",
        model: "gpt-6-luna",
        maxTurns: 30,
        runAgentTurn: runCodexAgentTurn,
        sourceEnv,
      });
      return outcome.finalText;
    });
  let bundle: E & BundleSelection;
  try {
    signal.throwIfAborted();
    await (deps.cloneRepo === undefined
      ? commandRunner(
          [
            "git",
            "clone",
            "--depth",
            "1",
            "--branch",
            "main",
            "--no-tags",
            "--",
            REPO_URL,
            workspace.repoDir,
          ],
          {
            cwd: workspace.tempDir,
            redactOutput: true,
            operation: "renovate-bundle-clone",
          },
        )
      : deps.cloneRepo(workspace.repoDir, {
          signal,
          tempDir: workspace.tempDir,
        }));
    const baseSha = await commandRunner(["git", "rev-parse", "HEAD"], {
      cwd: workspace.repoDir,
    });
    if (
      !(await checkRankingPolicy(
        input,
        workspace.repoDir,
        baseSha,
        commandRunner,
      ))
    ) {
      return {
        result: resultFor(
          candidatePool.map((candidate) => ({
            id: candidate.id,
            status: "stale",
            reason:
              "Renovate release policy changed on main. Refresh the ranking before applying this update.",
          })),
        ),
      };
    }
    const trackedPathOutput = await commandRunner(["git", "ls-files", "-z"], {
      cwd: workspace.repoDir,
      trimStdout: false,
    });
    const repo = {
      repoDir: workspace.repoDir,
      baseSha,
      commandRunner,
      trackedPaths: new Set(trackedPathOutput.split("\0")),
    };
    const offered = await collectOfferedCandidates({
      candidatePool,
      reservedPaths,
      repo,
      which: deps.which ?? Bun.which,
      dispositions,
    });
    const anchor = offered[0];
    if (anchor === undefined) return { result: resultFor(dispositions) };

    const rawChoice = await runTurn({
      repoDir: workspace.repoDir,
      prompt: choicePrompt(offered, input.enrichmentByCandidate),
      signal,
    });
    try {
      const choice = parseAgentChoice(rawChoice, offered);
      const oversized = choice.oversized.map(
        (id): RenovateBundleDisposition => ({
          id,
          status: "oversized",
          reason:
            "The implementation agent assessed the migration or required verification above M.",
        }),
      );
      if (choice.included.length === 0)
        return { result: resultFor([...dispositions, ...oversized]) };
      const evidence = await prepare({
        ...repo,
        tempDir: workspace.tempDir,
        candidates: choice.included,
        reservedPaths,
        verificationSandbox: deps.commandRunner === undefined,
      });
      dispositions.push(...oversized);
      bundle = {
        ...evidence,
        baseSha,
        candidateIds: choice.included.map((candidate) => candidate.id),
        candidates: choice.included,
      };
    } catch (error: unknown) {
      signal.throwIfAborted();
      if (offered.length > 1)
        return { result: resultFor(dispositions), retryAnchor: anchor };
      const detail = error instanceof Error ? error.message : String(error);
      dispositions.push({
        id: anchor.id,
        status: "failed",
        reason: detail.slice(0, 500),
      });
      return { result: resultFor(dispositions) };
    }
  } finally {
    await workspace.cleanup().catch(() => {
      console.warn(
        "Failed to clean up the disposable Renovate bundle checkout.",
      );
    });
  }
  signal.throwIfAborted();
  return {
    bundle,
    result: resultFor(dispositions, bundle.candidateIds),
  };
}

async function prepareBundle<E extends ProposedBundleEvidence>(
  input: RenovateBundleInput,
  options: {
    signal: AbortSignal;
    deps: BundleDependencies;
    prepare: BundlePreparation<E>;
  },
): Promise<BundleAttempt<E>> {
  const first = await tryBundle(input, options);
  if (first.retryAnchor === undefined) return first;

  // Recheck the highest-ranked change on a clean clone before attributing a
  // bundled failure to it. The remaining candidates stay available next call.
  const retry = await tryBundle(
    { ...input, candidates: [first.retryAnchor] },
    options,
  );
  return {
    ...retry,
    result: {
      ...retry.result,
      dispositions: [
        ...first.result.dispositions,
        ...retry.result.dispositions,
      ],
      attemptedCandidateIds: [
        ...new Set([
          ...first.result.attemptedCandidateIds,
          ...retry.result.attemptedCandidateIds,
        ]),
      ],
    },
  };
}

async function withBundleActivity<T>(
  deps: BundleDependencies,
  run: (signal: AbortSignal) => Promise<T>,
): Promise<T> {
  const { signal, dispose } = createRemediationActivitySignal(
    CALL_SITE,
    deps.signal,
  );
  defaultHeartbeat();
  const heartbeat = setInterval(defaultHeartbeat, HEARTBEAT_INTERVAL_MS);
  try {
    return await run(signal);
  } finally {
    clearInterval(heartbeat);
    dispose();
  }
}

export async function executeRenovateBundle(
  input: RenovateBundleInput,
  publish: PublishBundle,
  deps: BundleDependencies = {},
): Promise<RenovateBundleResult> {
  return withBundleActivity(deps, async (signal) => {
    const { bundle, result } = await prepareBundle(input, {
      signal,
      deps,
      prepare: verifyPreparedRenovateBundle,
    });
    if (bundle === undefined) return result;
    signal.throwIfAborted();
    const publication = await publish({ ...bundle, signal });
    return { ...result, publication };
  });
}

export async function proposeRenovateBundle(
  input: RenovateBundleInput,
  deps: BundleDependencies = {},
) {
  return withBundleActivity(deps, async (signal) => {
    const { bundle, result } = await prepareBundle(input, {
      signal,
      deps: {
        ...deps,
        // Bubblewrap 0.12 opens bind-mount ancestors for reading. The Codex
        // launcher uses the provider UID as its group and clears other groups.
        createWorkspace:
          deps.createWorkspace ??
          ((slug) => createScratchWorkspace(slug, providerSubprocessUid())),
      },
      prepare: inspectProposedRenovateBundle,
    });
    return { bundle, result };
  });
}
