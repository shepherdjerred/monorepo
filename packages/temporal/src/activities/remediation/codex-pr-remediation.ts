import { mkdir } from "node:fs/promises";
import nodePath from "node:path";
import { Context } from "@temporalio/activity";
import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";
import { createAgentTaskSecretTokenState } from "#activities/agent/agent-task-env.ts";
import {
  runCommand as defaultRunCommand,
  type GitCommandRunner,
} from "#activities/scout/scout-season-refresh-git.ts";
import { isReportRemediationEnabled } from "#config/report-remediation.ts";
import {
  createAgentSecretRefreshHandler,
  createTemporalAgentEventHandler,
} from "#lib/agent-runner/callbacks.ts";
import { runCodexAgentTurn } from "#lib/agent-runner/codex.ts";
import type {
  AgentTurnOutcome,
  RunCodexAgentTurnInput,
} from "#lib/agent-runner/contract.ts";
import {
  AgentTurnExecutionError,
  nonRetryableGenerationFailure,
} from "#lib/agent-runner/errors.ts";
import type { OpenAiWorkload } from "#shared/agent/openai-workload-credentials.ts";
import { codexApiAuth } from "#lib/agent-runner/llm-gateway-route.ts";
import { providerBudgetFailure } from "#lib/agent-runner/provider-budget.ts";
import { deferAiProviderBudget } from "#observability/metrics-ai-budget.ts";
import {
  ReportRemediationV1Schema,
  type ReportRemediationV1,
} from "@shepherdjerred/ops-model/reports/report-envelope.ts";
import { refusalFailure } from "./checkout-changes.ts";
import {
  checkAgentChanges,
  createRemediationGitRunner,
  runTurnInCheckout,
  type stopAgentProcesses,
  type RemediationCommands,
} from "./checkouts.ts";
import {
  createScratchWorkspace,
  remediationAgentEnv,
  remediationDenyReadPaths,
} from "./codex-pr-remediation-git.ts";
import {
  createRemediationActivitySignal,
  publishVerifiedRemediationPr,
  type RemediationPublishDependencies,
} from "./codex-pr-remediation-publish.ts";

const REPO_URL = "https://github.com/shepherdjerred/monorepo.git";
const MAIN_BRANCH = "main";
const HEARTBEAT_INTERVAL_MS = 10_000;
const DEFAULT_MODEL = "gpt-6-luna";
const DEFAULT_MAX_TURNS = 30;
const DEFAULT_CLONE_ARGS = [
  "--branch",
  MAIN_BRANCH,
  "--single-branch",
  "--depth",
  "1",
] as const;

export const REMEDIATION_DISABLED_SUMMARY =
  "Automated report remediation is disabled by feature flag.";

export type RemediationStepContext = {
  signal: AbortSignal;
  commandRunner: GitCommandRunner;
};

export type CodexPrVerificationResult<TExtra = undefined> = {
  verifiedFiles: string[];
  resolvedCount: number;
  unresolvedCount: number;
  verificationSummary: string;
  extraNotes?: string;
  autoMerge?: boolean;
  extra?: TExtra;
};

const REMEDIATION_WORKLOADS = {
  "deps-summary-remediation": "deps-summary",
  "link-rot-remediation": "link-rot-remediation",
  "main-vuln-remediation": "main-vuln-remediation",
  "renovate-bundle": "renovate-proposal",
} as const satisfies Record<string, OpenAiWorkload>;

type RemediationCallSite = keyof typeof REMEDIATION_WORKLOADS;

export type RunCodexPrRemediationInput<TExtra = undefined> = {
  slug: string;
  callSite: RemediationCallSite;
  failureTypePrefix: string;
  prTitle: string;
  prWhy: string;
  prWhat: string;
  prompt: string | ((repoDir: string) => string | Promise<string>);
  model?: string;
  maxTurns?: number;
  autoMerge: boolean;
  formatFiles?: boolean;
  cloneArgs?: readonly string[];
  isAllowedPath: (path: string) => boolean;
  prepareRepo?: (
    repoDir: string,
    context: RemediationStepContext,
  ) => Promise<void>;
  verifyAndFilter: (
    repoDir: string,
    changedFiles: string[],
    context: RemediationStepContext,
  ) => Promise<CodexPrVerificationResult<TExtra>>;
  stage?: string;
};

export type CodexPrRemediationDependencies = RemediationPublishDependencies & {
  isRemediationEnabled?: (stage?: string) => Promise<boolean>;
  createWorkspace?: (slug: string) => Promise<{
    tempDir: string;
    repoDir: string;
    cleanup: () => Promise<void>;
  }>;
  repoUrl?: string;
  runAgentTurn?: (input: RunCodexAgentTurnInput) => Promise<AgentTurnOutcome>;
  stopProcesses?: typeof stopAgentProcesses;
  commandRunner?: GitCommandRunner;
  env?: Readonly<Record<string, string | undefined>>;
  signal?: AbortSignal;
};

function safeHeartbeat(payload: Record<string, unknown>): void {
  try {
    Context.current().heartbeat(payload);
  } catch {
    // Outside a Temporal Activity context (unit tests / local harnesses).
  }
}

export async function runRemediationCodexTurn(input: {
  repoDir: string;
  prompt: string;
  callSite: RemediationCallSite;
  failureTypePrefix: string;
  model: string;
  maxTurns: number;
  signal: AbortSignal;
  runAgentTurn: (turn: RunCodexAgentTurnInput) => Promise<AgentTurnOutcome>;
  sourceEnv: Readonly<Record<string, string | undefined>>;
  stopProcesses?: typeof stopAgentProcesses | undefined;
}): Promise<AgentTurnOutcome> {
  input.signal.throwIfAborted();
  const workload = REMEDIATION_WORKLOADS[input.callSite];
  const auth = codexApiAuth(workload, input.sourceEnv);
  const secretState = await createAgentTaskSecretTokenState(
    undefined,
    input.sourceEnv,
  );
  // The rest of the scratch space is closed to the agent, so its temporary
  // files go to an ignored directory of its own checkout.
  const agentTmp = nodePath.join(input.repoDir, "node_modules/.tmp");
  await mkdir(agentTmp, { recursive: true });
  let seenEvents = 0;
  const beforeEvent = createAgentSecretRefreshHandler(secretState.refresh);
  const onEvent = createTemporalAgentEventHandler({
    nextEventCount: () => {
      seenEvents += 1;
      return seenEvents;
    },
    heartbeat: safeHeartbeat,
  });

  try {
    const turn = {
      service: "temporal",
      callSite: input.callSite,
      prompt: input.prompt,
      model: input.model,
      maxTurns: input.maxTurns,
      turnBudgetKind: "tool-steps",
      cwd: input.repoDir,
      auth,
      env: { ...remediationAgentEnv(input.sourceEnv), TMPDIR: agentTmp },
      signal: input.signal,
      sandboxPolicy: {
        sandboxMode: "workspace-write",
        networkAccessEnabled: true,
        webSearchMode: "live",
      },
      scopedPermissions: {
        denyReadPaths: remediationDenyReadPaths(),
        unixSockets: [],
      },
      redactTokens: secretState.tokens,
      beforeEvent,
      onEvent,
    } satisfies RunCodexAgentTurnInput;
    return await runTurnInCheckout(
      input.repoDir,
      () => input.runAgentTurn(turn),
      input.stopProcesses,
    );
  } catch (error: unknown) {
    const budget = providerBudgetFailure(error);
    if (
      budget !== undefined &&
      !(
        error instanceof AgentTurnExecutionError && error.possiblyAppliedEffects
      )
    ) {
      throw deferAiProviderBudget(workload, budget);
    }
    if (error instanceof AgentTurnExecutionError && error.generationStarted) {
      throw nonRetryableGenerationFailure(error, input.failureTypePrefix);
    }
    throw error;
  }
}

async function cloneAgentCheckout(
  commands: RemediationCommands,
  input: {
    repoUrl: string;
    repoDir: string;
    cloneArgs: readonly string[] | undefined;
  },
): Promise<GitCommandRunner> {
  const run = await createRemediationGitRunner(commands.tempDir, commands);
  const cloneArgs = input.cloneArgs ?? DEFAULT_CLONE_ARGS;
  await run(
    ["git", "clone", ...cloneArgs, "--", input.repoUrl, input.repoDir],
    { cwd: commands.tempDir, redactOutput: true, operation: "repo-clone" },
  );
  return run;
}

export async function runCodexPrRemediationWithExtra<TExtra = undefined>(
  input: RunCodexPrRemediationInput<TExtra>,
  deps: CodexPrRemediationDependencies = {},
): Promise<{ remediation: ReportRemediationV1; extra: TExtra | undefined }> {
  const checkEnabled = deps.isRemediationEnabled ?? isReportRemediationEnabled;
  if (!(await checkEnabled(input.stage))) {
    return {
      remediation: ReportRemediationV1Schema.parse({
        outcome: "skipped",
        changedFiles: [],
        summary: REMEDIATION_DISABLED_SUMMARY,
      }),
      extra: undefined,
    };
  }

  const { signal, dispose } = createRemediationActivitySignal(
    input.callSite,
    deps.signal,
  );
  const startMs = Date.now();

  return await withActivityHeartbeat(
    {
      intervalMs: HEARTBEAT_INTERVAL_MS,
      heartbeat: () => {
        safeHeartbeat({
          phase: input.callSite,
          elapsedMs: Date.now() - startMs,
        });
      },
    },
    async () => {
      const createWorkspace = deps.createWorkspace ?? createScratchWorkspace;
      const workspace = await createWorkspace(input.slug);
      const sourceEnv = deps.env ?? Bun.env;
      const baseCommandRunner = deps.commandRunner ?? defaultRunCommand;
      const repoUrl = deps.repoUrl ?? REPO_URL;
      const commands = {
        tempDir: workspace.tempDir,
        sourceEnv,
        commandRunner: ((command, options) => {
          signal.throwIfAborted();
          return baseCommandRunner(command, { ...options, signal });
        }) satisfies GitCommandRunner,
      };

      try {
        signal.throwIfAborted();
        const commandRunner = await cloneAgentCheckout(commands, {
          repoUrl,
          repoDir: workspace.repoDir,
          cloneArgs: input.cloneArgs,
        });

        if (input.prepareRepo !== undefined) {
          signal.throwIfAborted();
          await input.prepareRepo(workspace.repoDir, { signal, commandRunner });
        }
        const baseSha = await commandRunner(["git", "rev-parse", "HEAD"], {
          cwd: workspace.repoDir,
        });
        const prompt =
          typeof input.prompt === "function"
            ? await input.prompt(workspace.repoDir)
            : input.prompt;
        const agentOutcome = await runRemediationCodexTurn({
          repoDir: workspace.repoDir,
          prompt,
          callSite: input.callSite,
          failureTypePrefix: input.failureTypePrefix,
          model: input.model ?? DEFAULT_MODEL,
          maxTurns: input.maxTurns ?? DEFAULT_MAX_TURNS,
          signal,
          runAgentTurn: deps.runAgentTurn ?? runCodexAgentTurn,
          sourceEnv,
          stopProcesses: deps.stopProcesses,
        });

        // From here on nothing runs in the agent's checkout.
        const { verification, changes } = await checkAgentChanges({
          ...commands,
          agentRepoDir: workspace.repoDir,
          repoUrl,
          baseSha,
          spec: input,
          signal,
        });

        if (changes.length === 0) {
          return {
            remediation: ReportRemediationV1Schema.parse({
              outcome: "no-changes",
              changedFiles: [],
              resolvedCount: verification.resolvedCount,
              unresolvedCount: verification.unresolvedCount,
              summary: verification.verificationSummary,
            }),
            extra: verification.extra,
          };
        }

        const remediation = await publishVerifiedRemediationPr({
          ...commands,
          repoUrl,
          baseSha,
          changes,
          slug: input.slug,
          prTitle: input.prTitle,
          prWhy: input.prWhy,
          prWhat: input.prWhat,
          resolvedCount: verification.resolvedCount,
          unresolvedCount: verification.unresolvedCount,
          verificationSummary: verification.verificationSummary,
          extraNotes: verification.extraNotes,
          agentNotes: agentOutcome.finalText,
          autoMerge: verification.autoMerge ?? input.autoMerge,
          signal,
          deps,
        });
        return { remediation, extra: verification.extra };
      } catch (error: unknown) {
        throw refusalFailure(error, input.failureTypePrefix);
      } finally {
        dispose();
        await workspace.cleanup().catch((cleanupError: unknown) => {
          const error =
            cleanupError instanceof Error
              ? cleanupError.message
              : String(cleanupError);
          console.warn(
            JSON.stringify({
              level: "warning",
              component: input.callSite,
              msg: "Failed to clean up remediation scratch directory",
              tempDir: workspace.tempDir,
              error,
            }),
          );
        });
      }
    },
  );
}

export async function runCodexPrRemediation(
  input: RunCodexPrRemediationInput,
  deps: CodexPrRemediationDependencies = {},
): Promise<ReportRemediationV1> {
  const { remediation } = await runCodexPrRemediationWithExtra(input, deps);
  return remediation;
}
