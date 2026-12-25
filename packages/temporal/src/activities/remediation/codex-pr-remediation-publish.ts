import { submitProducer } from "@shepherdjerred/root-scripts/lib/merge-producer.ts";
import { z } from "zod/v4";
import {
  activityCancellationSignalOrUndefined,
  startToCloseTimeoutMsOrUndefined,
} from "#activities/temporal-context.ts";
import {
  findOpenSeasonRefreshPr,
  openSeasonRefreshPr,
  runCommand as defaultRunCommand,
  type GitCommandRunner,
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

const AutoMergeStateSchema = z.enum(["true", "false"]);

async function readPrAutoMergeArmed(input: {
  repoDir: string;
  repoSlug: string;
  prUrl: string;
  ghToken: string;
  commandRunner: GitCommandRunner;
}): Promise<boolean> {
  const raw = await input.commandRunner(
    [
      "gh",
      "pr",
      "view",
      input.prUrl,
      "--repo",
      input.repoSlug,
      "--json",
      "autoMergeRequest",
      "--jq",
      ".autoMergeRequest != null",
    ],
    {
      cwd: input.repoDir,
      env: { GH_TOKEN: input.ghToken },
      redactOutput: true,
      operation: "pr-read-auto-merge",
    },
  );
  return AutoMergeStateSchema.parse(raw) === "true";
}

async function ensurePrAutoMergeDisabled(input: {
  repoDir: string;
  repoSlug: string;
  prUrl: string;
  ghToken: string;
  commandRunner: GitCommandRunner;
}): Promise<false> {
  let lastError = new Error("Failed to disable PR auto-merge");
  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      const armed = await readPrAutoMergeArmed(input);
      if (!armed) {
        return false;
      }
      await input.commandRunner(
        [
          "gh",
          "pr",
          "merge",
          input.prUrl,
          "--repo",
          input.repoSlug,
          "--disable-auto",
        ],
        {
          cwd: input.repoDir,
          env: { GH_TOKEN: input.ghToken },
          redactOutput: true,
          operation: "pr-disable-auto-merge",
        },
      );
      if (!(await readPrAutoMergeArmed(input))) {
        return false;
      }
      lastError = new Error(
        `Auto-merge remained enabled on ${input.prUrl} after --disable-auto`,
      );
    } catch (error: unknown) {
      lastError = error instanceof Error ? error : new Error(String(error));
    }
  }
  throw lastError;
}

export async function configureRemediationPrAutoMerge(input: {
  headSha?: string;
  repoDir: string;
  repoSlug: string;
  prUrl: string;
  ghToken: string;
  autoMerge: boolean;
  commandRunner?: GitCommandRunner;
}): Promise<boolean> {
  const commandRunner = input.commandRunner ?? defaultRunCommand;
  if (!input.autoMerge) {
    return ensurePrAutoMergeDisabled({ ...input, commandRunner });
  }

  try {
    if (
      input.repoSlug === "shepherdjerred/monorepo" &&
      (await submitProducer({
        producer: "link-rot",
        pr: input.prUrl,
        githubToken: input.ghToken,
        headSha: input.headSha,
      }))
    )
      return true;
    await commandRunner(
      [
        "gh",
        "pr",
        "merge",
        "--repo",
        input.repoSlug,
        "--auto",
        "--squash",
        input.prUrl,
      ],
      {
        cwd: input.repoDir,
        env: { GH_TOKEN: input.ghToken },
        redactOutput: true,
        operation: "pr-enable-auto-merge",
      },
    );
    return true;
  } catch (error: unknown) {
    console.warn(
      JSON.stringify({
        level: "warning",
        component: "codex-pr-remediation",
        msg: "Failed to configure auto-merge on remediation PR; preserving PR for manual review",
        prUrl: input.prUrl,
        error: error instanceof Error ? error.message : String(error),
      }),
    );
    return false;
  }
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
