import { WorkflowIdReusePolicy } from "@temporalio/common";
import { withBoundedTemporalClient } from "#client";
import {
  codeReviewConfig,
  type CodeReviewRuntimeConfig,
} from "#config/code-review.ts";
import { createGitHubAppInstallationToken } from "#lib/github-app-token.ts";
import {
  prCodeReviewAssignmentsTotal,
  prCodeReviewDurationSeconds,
  prCodeReviewOutcomesTotal,
  prCodeReviewProviderCooldownsTotal,
  prCodeReviewProviderOutcomesTotal,
} from "#observability/metrics-code-review.ts";
import {
  CODE_REVIEW_COORDINATOR_WORKFLOW_ID,
  CODE_REVIEW_STATUS_CONTEXT,
  type ClaimProviderSignalPayload,
  type ReportProviderOutcomePayload,
} from "#shared/ci/code-review.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { defaultCreateCommitStatus } from "./code-review-octokit.ts";
import {
  inspectPrReviewContextImpl,
  triggerAndObserveProviderImpl,
  verifyAndCheckBlockingThreadsImpl,
} from "./code-review-github.ts";
import type {
  CodeReviewActivityDeps,
  InspectPrReviewContextInput,
  InspectPrReviewContextResult,
  PostCodeReviewCommitStatusInput,
  TriggerAndObserveProviderInput,
  TriggerAndObserveProviderResult,
  VerifyAndCheckBlockingThreadsInput,
  VerifyAndCheckBlockingThreadsResult,
} from "./code-review-types.ts";

/** Strictly below `codeReviewActivitiesProxy`'s 2-minute `startToCloseTimeout`. */
const CODE_REVIEW_TEMPORAL_DEADLINE_MS = 45_000;

export function createCodeReviewActivities(deps: CodeReviewActivityDeps = {}) {
  const createInstallationToken =
    deps.createInstallationToken ?? createGitHubAppInstallationToken;
  const withTemporalClient = async <T>(
    operation: (
      client: Awaited<
        ReturnType<NonNullable<CodeReviewActivityDeps["getTemporalClient"]>>
      >,
    ) => Promise<T>,
  ): Promise<T> => {
    if (deps.getTemporalClient !== undefined) {
      return await operation(await deps.getTemporalClient());
    }
    return await withBoundedTemporalClient(
      undefined,
      CODE_REVIEW_TEMPORAL_DEADLINE_MS,
      operation,
    );
  };
  const getRuntimeConfig = deps.getRuntimeConfig ?? codeReviewConfig;
  const createCommitStatus =
    deps.createCommitStatus ?? defaultCreateCommitStatus;

  return {
    async loadCodeReviewRuntimeConfig(): Promise<CodeReviewRuntimeConfig> {
      return await getRuntimeConfig();
    },

    async inspectPrReviewContext(
      input: InspectPrReviewContextInput,
    ): Promise<InspectPrReviewContextResult> {
      return await inspectPrReviewContextImpl(input, deps);
    },

    async dispatchCoordinatorClaim(
      payload: ClaimProviderSignalPayload,
    ): Promise<void> {
      await withTemporalClient(async (client) => {
        await client.workflow.signalWithStart("codeReviewCoordinatorWorkflow", {
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: CODE_REVIEW_COORDINATOR_WORKFLOW_ID,
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          signal: "claimProvider",
          signalArgs: [payload],
        });
      });
    },

    async reportCoordinatorOutcome(
      payload: ReportProviderOutcomePayload,
    ): Promise<void> {
      await withTemporalClient(async (client) => {
        await client.workflow.signalWithStart("codeReviewCoordinatorWorkflow", {
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: CODE_REVIEW_COORDINATOR_WORKFLOW_ID,
          workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
          signal: "reportProviderOutcome",
          signalArgs: [payload],
        });
      });
      prCodeReviewAssignmentsTotal.inc({ provider: payload.providerId });
      prCodeReviewProviderOutcomesTotal.inc({
        provider: payload.providerId,
        outcome: payload.outcome,
      });
      if (payload.cooldownMs > 0) {
        prCodeReviewProviderCooldownsTotal.inc({
          provider: payload.providerId,
          reason: payload.outcome,
        });
      }
    },

    async postCodeReviewCommitStatus(
      input: PostCodeReviewCommitStatusInput,
    ): Promise<void> {
      const { token } = await createInstallationToken();
      await createCommitStatus(token, {
        owner: input.owner,
        repo: input.repo,
        sha: input.sha,
        context: CODE_REVIEW_STATUS_CONTEXT,
        state: input.state,
        description: input.description.slice(0, 140),
        targetUrl: input.targetUrl,
      });
      if (
        (input.state === "success" || input.state === "failure") &&
        input.recordOutcome !== false
      ) {
        const reason =
          input.reason ??
          (input.state === "success" ? "clean" : "blocking-findings");
        prCodeReviewOutcomesTotal.inc({
          result: input.state,
          reason,
        });
        if (input.durationSeconds !== undefined) {
          prCodeReviewDurationSeconds.observe(
            { result: input.state },
            input.durationSeconds,
          );
        }
      }
    },

    async triggerAndObserveProvider(
      input: TriggerAndObserveProviderInput,
    ): Promise<TriggerAndObserveProviderResult> {
      return await triggerAndObserveProviderImpl(input, deps);
    },

    async verifyAndCheckBlockingThreads(
      input: VerifyAndCheckBlockingThreadsInput,
    ): Promise<VerifyAndCheckBlockingThreadsResult> {
      return await verifyAndCheckBlockingThreadsImpl(input, deps);
    },
  };
}

export const codeReviewActivities = createCodeReviewActivities();
export type CodeReviewActivities = typeof codeReviewActivities;
