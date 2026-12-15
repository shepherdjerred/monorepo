import { Worker } from "@temporalio/worker";
import type { TestWorkflowEnvironment } from "@temporalio/testing";
import { expect } from "vitest";
import type { MediaNetworkActivities } from "@shepherdjerred/media/automation";
import { createMediaFileActivities } from "@shepherdjerred/media/automation/files";
import {
  createMovieNetworkWorkerActivitiesV4,
  createMovieFileWorkerActivitiesV4,
} from "#activities/media/movie-editions.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { compensationCall } from "#activities/media/compensation-execution.ts";
import {
  awaitWorkflowResultWithDeadline,
  startWorkflowOnMediaQueue,
} from "./role-worker.ts";

type NetworkMovie = Awaited<
  ReturnType<Parameters<typeof createMovieNetworkWorkerActivitiesV4>[0]>
>["movie"];
type FileMovie = Awaited<
  ReturnType<Parameters<typeof createMovieFileWorkerActivitiesV4>[0]>
>["movie"];

/** Real V4 role adapters and separate queues, without scenario assertions. */
export async function startMovieRoleActivitiesV4(
  environment: TestWorkflowEnvironment,
  scenario: {
    movie: NetworkMovie;
    fileMovie: FileMovie;
    fileContext: Parameters<typeof createMediaFileActivities>[0];
    finishMediaOperation: MediaNetworkActivities["finishMediaOperation"];
  },
  roles: { workers: Worker[]; running: Promise<void>[] },
  additionalNetwork: NonNullable<
    Parameters<typeof Worker.create>[0]["activities"]
  > = {},
) {
  const network = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "dev",
    taskQueue: TASK_QUEUES.MEDIA_NETWORK,
    activities: {
      ...createMovieNetworkWorkerActivitiesV4(() =>
        Promise.resolve({ movie: scenario.movie }),
      ),
      ...additionalNetwork,
      finishMediaOperation: scenario.finishMediaOperation,
    },
  });
  roles.workers.push(network);
  roles.running.push(network.run());
  const files = await Worker.create({
    connection: environment.nativeConnection,
    namespace: "dev",
    taskQueue: TASK_QUEUES.MEDIA_FILES,
    activities: {
      ...createMovieFileWorkerActivitiesV4(() =>
        Promise.resolve({ movie: scenario.fileMovie }),
      ),
      prepareSubtitleSpeechV1: (
        input: Parameters<
          ReturnType<
            typeof createMediaFileActivities
          >["prepareSubtitleSpeechV1"]
        >[0],
      ) => {
        const observed = { wall: Date.now(), monotonic: performance.now() };
        return compensationCall((execution) =>
          createMediaFileActivities({
            ...scenario.fileContext,
            publicationExecution: () => ({
              ...execution,
              observed,
              checkpoint: () => execution.checkpoint("subtitle-speech"),
            }),
          }).prepareSubtitleSpeechV1(input),
        );
      },
    },
  });
  roles.workers.push(files);
  roles.running.push(files.run());
}

const ATTEMPT_BIRTH_KEYS = [
  "operationId",
  "edition",
  "releaseId",
  "sponsorRequestId",
  "mediaIds",
  "generations",
  "recoveryEpoch",
  "identityEvidence",
  "movieEditionChoiceId",
  "movieEditionChoiceRevision",
  "movieEditionAuthority",
] as const;

type AttemptBirthRecord = Record<
  (typeof ATTEMPT_BIRTH_KEYS)[number],
  unknown
> & {
  id?: unknown;
};

/** Project immutable attempt birth identity fields for retry/continuation assertions. */
export function attemptBirthIdentity(
  attempt: AttemptBirthRecord,
  options: { includeId?: boolean } = {},
): Record<string, unknown> {
  const result: Record<string, unknown> =
    options.includeId === true ? { id: attempt.id } : {};
  for (const key of ATTEMPT_BIRTH_KEYS) {
    result[key] = attempt[key];
  }
  return result;
}

type OutboxDispatchResult = { dispatched: number; deferred: number };

export function createReconcileMovieEditionDispatcher(
  environment: Pick<TestWorkflowEnvironment, "client">,
  scenario: {
    dispatch: (
      handler: (start: {
        workflowType: string;
        workflowId: string;
        input: Record<string, unknown>;
      }) => Promise<void>,
    ) => Promise<OutboxDispatchResult>;
  },
  unexpectedOperationMessage: string,
) {
  return (operationId: string) =>
    scenario.dispatch(async (start) => {
      if (start.input["operationId"] !== operationId)
        throw new Error(unexpectedOperationMessage);
      expect(start.workflowType).toBe("reconcileMovieEditionV4Workflow");
      await startWorkflowOnMediaQueue(environment, start);
    });
}

export async function runDispatchedReconcileMovieEdition(options: {
  environment: Pick<TestWorkflowEnvironment, "client">;
  dispatch: (operationId: string) => Promise<OutboxDispatchResult>;
  operationId: string;
  expectedOutcome: "completed" | "rejected";
  expectZeroDeferred?: boolean;
}) {
  const dispatched = await options.dispatch(options.operationId);
  if (options.expectZeroDeferred === true) {
    expect(dispatched).toEqual({ dispatched: 1, deferred: 0 });
  } else {
    expect(dispatched.dispatched).toBe(1);
  }
  const workflowId = `media-operation-${options.operationId}`;
  const handle = options.environment.client.workflow.getHandle(workflowId);
  const result = awaitWorkflowResultWithDeadline(
    options.environment,
    workflowId,
  );
  if (options.expectedOutcome === "completed") {
    expect(await result).toEqual({ status: "completed" });
  } else {
    await expect(result).rejects.toThrow();
  }
  return handle;
}
