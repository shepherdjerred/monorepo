import {
  scoutSeasonRefreshDurationSeconds,
  scoutSeasonRefreshRunsTotal,
} from "#observability/metrics.ts";
import { createPullRequestToken } from "#lib/github-app-token.ts";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { refusalFailure } from "#activities/remediation/checkout-changes.ts";
import { createRemediationActivitySignal } from "#activities/remediation/codex-pr-remediation-publish.ts";
import {
  isActivityRetry,
  workflowRunIdOrUndefined,
} from "#activities/temporal-context.ts";
import { installScoutWorkspace } from "#activities/bot-clone.ts";
import {
  runSeasonAgent,
  type SeasonAgentRunResult,
} from "./scout-season-refresh-codex.ts";
import {
  findSeasonPullRequest,
  publishSeasonRefresh,
  type EarlierPullRequest,
} from "./season-refresh/publish.ts";
import {
  DRIFTED_SENTINEL,
  NO_DRIFT_SENTINEL,
  proposeSeasonRefresh,
  seasonSandbox,
  type SeasonProposal,
  type SeasonRefreshDependencies,
} from "./season-refresh/proposal.ts";
import {
  assessSeasonEvidence,
  type SeasonEvidenceAssessment,
} from "./scout-season-evidence.ts";
import { createActivityObservability } from "#activities/activity-observability.ts";

const COMPONENT = "scout-season-refresh";

const REPO_URL = "https://github.com/shepherdjerred/monorepo.git";
const REPO_SLUG = "shepherdjerred/monorepo";
const HEARTBEAT_INTERVAL_MS = 10_000;

export type ScoutSeasonRefreshInput = {
  dryRun?: boolean;
  workdir?: string;
  model?: string;
  maxTurns?: number;
};

const { jsonLog, captureWithContext, safeHeartbeat } =
  createActivityObservability(COMPONENT, "scoutSeasonRefresh");

export type ScoutSeasonRefreshOutcome =
  | "no-drift"
  | "pr-created"
  | "pr-skipped-dry-run"
  | "partial"
  | "failed";

export type ScoutSeasonRefreshResult = {
  outcome: ScoutSeasonRefreshOutcome;
  reason: string;
  changedFiles: string[];
  branchName: string | undefined;
  commitHash: string | undefined;
  prUrl: string | undefined;
  /** Set when an earlier attempt made the PR; this result has no evidence then. */
  earlierPr?: { state: EarlierPullRequest["state"]; url: string };
  diff: string | undefined;
  durationSeconds: number;
  costUsd: number | undefined;
  numTurns: number | undefined;
  sourceUrls: string[];
  requiredDates: string[];
  unsupportedDates: string[];
  sourceEvidenceComplete: boolean;
  sentinelAgreement: boolean;
  validationPassed: boolean;
};

function recordRun(
  outcome: "no-drift" | "pr-created" | "partial" | "failed",
  durationSeconds: number,
): void {
  scoutSeasonRefreshRunsTotal.inc({ outcome });
  scoutSeasonRefreshDurationSeconds.observe({ outcome }, durationSeconds);
}

function logSentinelDisagreement(
  filesChanged: number,
  sentinelText: string,
): void {
  const drifted = sentinelText.includes(DRIFTED_SENTINEL);
  const noDrift = sentinelText.includes(NO_DRIFT_SENTINEL);
  if (filesChanged === 0 && drifted) {
    jsonLog("warning", "Sentinel reported DRIFTED but no files changed", {
      sentinelText: sentinelText.slice(0, 200),
    });
  }
  if (noDrift && filesChanged > 0) {
    jsonLog("warning", "Sentinel reported NO_DRIFT but files changed");
  }
}

function noDriftResult(
  agent: SeasonAgentRunResult,
  durationSeconds: number,
  assessment: SeasonEvidenceAssessment,
): ScoutSeasonRefreshResult {
  recordRun("no-drift", durationSeconds);
  jsonLog("info", "Season refresh detected no drift", {
    durationSeconds,
    costUsd: agent.costUsd,
    numTurns: agent.numTurns,
  });
  return {
    ...assessment,
    outcome: "no-drift",
    reason: "no-diff",
    changedFiles: [],
    branchName: undefined,
    commitHash: undefined,
    prUrl: undefined,
    diff: undefined,
    durationSeconds,
    costUsd: agent.costUsd,
    numTurns: agent.numTurns,
  };
}

async function dryRunResult(args: {
  agent: SeasonAgentRunResult;
  files: string[];
  diff: string;
  id: string;
  durationSeconds: number;
  assessment: SeasonEvidenceAssessment;
}): Promise<ScoutSeasonRefreshResult> {
  const { agent, files, diff, id, durationSeconds, assessment } = args;
  recordRun("pr-created", durationSeconds);
  const diffPath = `/tmp/scout-season-refresh-${id}.diff`;
  await Bun.write(diffPath, diff);
  jsonLog("info", "Season refresh DRY_RUN — diff written, no PR opened", {
    diffPath,
    changedFiles: files,
    durationSeconds,
  });
  return {
    ...assessment,
    outcome: "pr-skipped-dry-run",
    reason: "dry-run",
    changedFiles: files,
    branchName: undefined,
    commitHash: undefined,
    prUrl: undefined,
    diff,
    durationSeconds,
    costUsd: agent.costUsd,
    numTurns: agent.numTurns,
  };
}

/** An earlier attempt made this PR, and its research and test results are lost. */
function earlierPrResult(
  published: EarlierPullRequest,
  branchName: string,
  durationSeconds: number,
  agent?: SeasonAgentRunResult,
): ScoutSeasonRefreshResult {
  const { commitHash, prUrl, changedFiles, state } = published;
  recordRun("pr-created", durationSeconds);
  jsonLog("info", "Season refresh returns the PR of an earlier attempt", {
    prUrl,
    state,
    branch: branchName,
  });
  return {
    outcome: "pr-created",
    reason: "earlier-attempt",
    changedFiles,
    branchName,
    commitHash,
    prUrl,
    earlierPr: { state, url: prUrl },
    diff: undefined,
    durationSeconds,
    costUsd: agent?.costUsd,
    numTurns: agent?.numTurns,
    sourceUrls: [],
    requiredDates: [],
    unsupportedDates: [],
    sourceEvidenceComplete: false,
    sentinelAgreement: false,
    validationPassed: false,
  };
}

async function realPrResult(args: {
  agent: SeasonAgentRunResult;
  files: string[];
  diff: string;
  branch: string;
  durationSeconds: number;
  proposal: SeasonProposal;
  sentinelText: string;
  assessment: SeasonEvidenceAssessment;
  deps: SeasonRefreshDependencies;
  signal: AbortSignal;
}): Promise<ScoutSeasonRefreshResult> {
  const { branch } = args;
  const title = "chore(scout-for-lol): refresh LoL season dates";
  const body = [
    "Automated weekly refresh of the LoL season schedule by the temporal",
    "`scout-season-refresh-weekly` workflow.",
    "",
    `Changed files: ${String(args.files.length)}`,
    "",
    "## Agent notes",
    "",
    args.sentinelText.length > 0 ? args.sentinelText : "(no notes; see diff)",
  ].join("\n");

  const published = await args.deps.publish({
    repoSlug: REPO_SLUG,
    baseSha: args.proposal.baseSha,
    branch,
    title,
    body,
    files: args.proposal.contents,
    signal: args.signal,
  });
  if ("state" in published) {
    return earlierPrResult(published, branch, args.durationSeconds, args.agent);
  }
  const { commitHash, prUrl, changedFiles } = published;

  recordRun("pr-created", args.durationSeconds);
  jsonLog("info", "Season refresh PR awaits human review", {
    prUrl,
    branch,
    commitHash,
    changedFiles,
    durationSeconds: args.durationSeconds,
  });

  return {
    ...args.assessment,
    outcome: "pr-created",
    reason: "drift-detected",
    changedFiles,
    branchName: branch,
    commitHash,
    prUrl,
    diff: args.diff,
    durationSeconds: args.durationSeconds,
    costUsd: args.agent.costUsd,
    numTurns: args.agent.numTurns,
  };
}

function partialResult(args: {
  agent: SeasonAgentRunResult;
  files: string[];
  diff: string;
  durationSeconds: number;
  assessment: SeasonEvidenceAssessment;
}): ScoutSeasonRefreshResult {
  recordRun("partial", args.durationSeconds);
  return {
    ...args.assessment,
    outcome: "partial",
    reason: args.assessment.reason ?? "incomplete evidence",
    changedFiles: args.files,
    branchName: undefined,
    commitHash: undefined,
    prUrl: undefined,
    diff: args.diff === "" ? undefined : args.diff,
    durationSeconds: args.durationSeconds,
    costUsd: args.agent.costUsd,
    numTurns: args.agent.numTurns,
  };
}

async function appToken(signal: AbortSignal): Promise<{ ghToken: string }> {
  signal.throwIfAborted();
  return { ghToken: await createPullRequestToken() };
}

const DEFAULT_DEPENDENCIES: SeasonRefreshDependencies = {
  repoUrl: REPO_URL,
  install: installScoutWorkspace,
  runAgent: runSeasonAgent,
  sandbox: seasonSandbox,
  assess: assessSeasonEvidence,
  publish: async (input) =>
    publishSeasonRefresh({ ...input, ...(await appToken(input.signal)) }),
  findPullRequest: async (input) =>
    findSeasonPullRequest({ ...input, ...(await appToken(input.signal)) }),
};

async function dispatchOutcome(args: {
  agent: SeasonAgentRunResult;
  files: string[];
  diff: string;
  id: string;
  branch: string;
  durationSeconds: number;
  dryRun: boolean;
  proposal: SeasonProposal;
  sentinelText: string;
  assessment: SeasonEvidenceAssessment;
  deps: SeasonRefreshDependencies;
  signal: AbortSignal;
}): Promise<ScoutSeasonRefreshResult> {
  if (
    !args.assessment.sourceEvidenceComplete ||
    !args.assessment.sentinelAgreement ||
    !args.assessment.validationPassed
  )
    return partialResult(args);
  if (args.files.length === 0)
    return noDriftResult(args.agent, args.durationSeconds, args.assessment);
  return args.dryRun ? dryRunResult(args) : realPrResult(args);
}

export async function refreshSeasons(
  input: ScoutSeasonRefreshInput,
  deps: SeasonRefreshDependencies = DEFAULT_DEPENDENCIES,
): Promise<ScoutSeasonRefreshResult> {
  const start = Date.now();
  // Every attempt of a run uses the same branch, so a retry finds it.
  const id = workflowRunIdOrUndefined() ?? crypto.randomUUID();
  const branch = `scout-season-refresh/${id}`;
  const dryRun = input.dryRun === true;

  const { signal, dispose } = createRemediationActivitySignal(COMPONENT);
  const heartbeat = () => {
    safeHeartbeat({ phase: "envelope", elapsedMs: Date.now() - start });
  };
  try {
    return await withActivityHeartbeat(
      { intervalMs: HEARTBEAT_INTERVAL_MS, heartbeat },
      async () => {
        // The result of an attempt can get lost after it opened the PR.
        const earlier =
          !dryRun && isActivityRetry()
            ? await deps.findPullRequest({
                repoSlug: REPO_SLUG,
                branch,
                signal,
              })
            : undefined;
        if (earlier !== undefined)
          return earlierPrResult(earlier, branch, (Date.now() - start) / 1000);
        const proposal = await proposeSeasonRefresh(
          { ...input, activityStartedAtMs: start },
          deps,
        );
        const { agent, diff, assessment } = proposal;
        const files = [...proposal.contents.keys()];
        const sentinelText = agent.resultText.trim();
        const durationSeconds = (Date.now() - start) / 1000;
        logSentinelDisagreement(files.length, sentinelText);
        const args = {
          agent,
          files,
          diff,
          id,
          branch,
          durationSeconds,
          dryRun,
          proposal,
          sentinelText,
          assessment,
          deps,
          signal,
        };
        return await dispatchOutcome(args);
      },
    );
  } catch (error_) {
    const error = refusalFailure(error_, "ScoutSeasonRefresh");
    const durationSeconds = (Date.now() - start) / 1000;
    recordRun("failed", durationSeconds);
    captureWithContext(error, { durationSeconds });
    const message = error instanceof Error ? error.message : String(error);
    jsonLog("error", "Season refresh failed", {
      durationSeconds,
      error: message,
    });
    throw error;
  } finally {
    dispose();
  }
}

export type ScoutSeasonRefreshActivities = typeof scoutSeasonRefreshActivities;

export const scoutSeasonRefreshActivities = {
  runScoutSeasonRefresh: (
    input: ScoutSeasonRefreshInput,
  ): Promise<ScoutSeasonRefreshResult> => refreshSeasons(input),
};
