import {
  activityCancellationSignalOrUndefined,
  startToCloseTimeoutMsOrUndefined,
} from "#activities/agent/agent-task-runtime.ts";
import {
  findOpenSeasonRefreshPr,
  openSeasonRefreshPr,
  type OpenPrInput,
  type OpenPrResult,
  type SeasonRefreshPrLocator,
} from "#activities/scout/scout-season-refresh-git.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import {
  ReportRemediationV1Schema,
  type ReportRemediationV1,
} from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import {
  applyRemediationChanges,
  assertStagedRemediation,
  type RemediationChange,
} from "./checkout-changes.ts";
import {
  createRemediationCheckout,
  type RemediationCommands,
} from "./checkouts.ts";
import {
  buildRemediationPrBody,
  remediationBranchName,
  unifiedDiffForFiles,
} from "./codex-pr-remediation-git.ts";
import { configureRemediationPrAutoMerge } from "./codex-pr-remediation-auto-merge.ts";

const REPO_SLUG = "shepherdjerred/monorepo";
const MAIN_BRANCH = "main";

export type RemediationPublishDependencies = {
  mintGitHubToken?: () => Promise<string>;
  findOpenPr?: (locator: SeasonRefreshPrLocator) => Promise<string | undefined>;
  openPr?: (input: OpenPrInput) => Promise<OpenPrResult>;
  configureAutoMerge?: (input: {
    headSha?: string;
    repoDir: string;
    repoSlug: string;
    prUrl: string;
    ghToken: string;
    autoMerge: boolean;
  }) => Promise<boolean>;
};

export function createRemediationActivitySignal(
  callSite: string,
  injectedSignal?: AbortSignal,
): { signal: AbortSignal; dispose: () => void } {
  const activitySignal = activityCancellationSignalOrUndefined();
  const timeoutController = new AbortController();
  const timeoutMs = startToCloseTimeoutMsOrUndefined();
  const timeoutTimer =
    timeoutMs === undefined
      ? undefined
      : setTimeout(
          () => {
            timeoutController.abort(
              new Error(
                `${callSite} stopped before Temporal start-to-close timeout`,
              ),
            );
          },
          Math.max(1, timeoutMs - 15_000),
        );
  const signal = AbortSignal.any([
    timeoutController.signal,
    ...(activitySignal === undefined ? [] : [activitySignal]),
    ...(injectedSignal === undefined ? [] : [injectedSignal]),
  ]);
  return {
    signal,
    dispose: () => {
      if (timeoutTimer !== undefined) {
        clearTimeout(timeoutTimer);
      }
    },
  };
}

/**
 * Publish from a checkout in which nothing was installed or run. It receives
 * the checked file contents and nothing else.
 */
export async function publishVerifiedRemediationPr(
  input: RemediationCommands & {
    repoUrl: string;
    baseSha: string;
    changes: readonly RemediationChange[];
    slug: string;
    prTitle: string;
    prWhy: string;
    prWhat: string;
    resolvedCount: number;
    unresolvedCount: number;
    verificationSummary: string;
    extraNotes: string | undefined;
    agentNotes: string | undefined;
    autoMerge: boolean;
    signal: AbortSignal;
    deps: RemediationPublishDependencies;
  },
): Promise<ReportRemediationV1> {
  input.signal.throwIfAborted();
  const checkout = await createRemediationCheckout({
    ...input,
    label: "publish",
  });
  const { repoDir, run } = checkout;
  await applyRemediationChanges(repoDir, input.changes);
  const files = input.changes.map((change) => change.path);
  const unifiedDiff = await unifiedDiffForFiles(repoDir, files, run);
  const branch = remediationBranchName(input.slug, unifiedDiff);
  input.signal.throwIfAborted();
  const ghToken = await (input.deps.mintGitHubToken?.() ??
    createGitHubAppInstallationToken().then((res) => res.token));
  const findOpenPr =
    input.deps.findOpenPr ??
    ((locator) => findOpenSeasonRefreshPr(locator, run));
  const openPr = input.deps.openPr ?? openSeasonRefreshPr;
  const configureAutoMerge =
    input.deps.configureAutoMerge ??
    ((autoMergeInput) =>
      configureRemediationPrAutoMerge({
        ...autoMergeInput,
        commandRunner: run,
      }));
  input.signal.throwIfAborted();
  const existingPrUrl = await findOpenPr({
    repoDir,
    branch,
    ghToken,
    repoSlug: REPO_SLUG,
    signal: input.signal,
  });
  const outcome = existingPrUrl === undefined ? "pr-created" : "pr-reused";
  const trimmedNotes = (input.agentNotes ?? "").trim();
  const demoContent =
    input.extraNotes ??
    (trimmedNotes === ""
      ? `\`\`\`diff\n${unifiedDiff.slice(0, 1200)}\n\`\`\``
      : trimmedNotes.slice(0, 1500));
  const body = buildRemediationPrBody({
    why: input.prWhy,
    what: input.prWhat,
    changedFiles: files,
    resolvedCount: input.resolvedCount,
    unresolvedCount: input.unresolvedCount,
    verificationSummary: input.verificationSummary,
    demo: demoContent,
    autoMerge: input.autoMerge,
  });
  input.signal.throwIfAborted();
  const { commitHash, prUrl } = await openPr({
    repoDir,
    tempDir: checkout.dir,
    branch,
    title: input.prTitle,
    body,
    files,
    ghToken,
    repoSlug: REPO_SLUG,
    mainBranch: MAIN_BRANCH,
    signal: input.signal,
    commandRunner: run,
    beforeCommit: () => assertStagedRemediation(checkout, input.changes),
  });
  input.signal.throwIfAborted();
  const autoMergeEnabled = await configureAutoMerge({
    headSha: commitHash,
    repoDir,
    repoSlug: REPO_SLUG,
    prUrl,
    ghToken,
    autoMerge: input.autoMerge,
  });

  return ReportRemediationV1Schema.parse({
    outcome,
    prUrl,
    branchName: branch,
    commitSha: commitHash,
    autoMergeEnabled,
    changedFiles: files,
    resolvedCount: input.resolvedCount,
    unresolvedCount: input.unresolvedCount,
    summary: input.verificationSummary,
  });
}
