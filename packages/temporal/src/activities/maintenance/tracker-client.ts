import { activityInfo } from "@temporalio/activity";
import { ApplicationFailure } from "@temporalio/common";
import {
  createTRPCClient,
  routerType,
  httpLink,
  TRPCClientError,
} from "@trpc/client";
import { z } from "zod";
import type { AppRouter } from "@shepherdjerred/tracker/contract";

const TRACKER_URL = "http://tracker.tracker.svc.cluster.local:7351/trpc";
const TrackerErrorDataSchema = z.object({
  code: z.enum(["FORBIDDEN", "BAD_REQUEST"]).optional(),
});

/** The private in-cluster Tracker API; only infra workers have egress to it. */
export function trackerClient() {
  return createTRPCClient({
    router: routerType<AppRouter>(),
    links: [httpLink({ url: TRACKER_URL })],
  });
}

export type TrackerRunnerActor = {
  key: `runner:temporal:${string}`;
  kind: "runner";
  name: string;
  metadata: { harness: "temporal"; sessionId: string };
};

/** The Workflow run that writes, as Tracker's runner actor. */
export function trackerRunnerActor(
  name: string,
  errorType: string,
): TrackerRunnerActor {
  const runId = activityInfo().workflowExecution?.runId;
  if (runId === undefined)
    throw ApplicationFailure.nonRetryable(
      `${name} requires a Temporal Workflow identity`,
      errorType,
    );
  return {
    key: `runner:temporal:${runId}`,
    kind: "runner",
    name,
    metadata: { harness: "temporal", sessionId: runId },
  };
}

function trackerErrorCode(error: unknown) {
  return error instanceof TRPCClientError
    ? TrackerErrorDataSchema.safeParse(error.data).data?.code
    : undefined;
}

/** Tracker's intentional write freeze: a soft, recorded outcome, not a failure. */
export function trackerWritesPaused(error: unknown): boolean {
  return (
    error instanceof TRPCClientError &&
    trackerErrorCode(error) === "FORBIDDEN" &&
    error.message === "Tracker writes are paused"
  );
}

/** Tracker refused the request's shape; retrying cannot help. */
export function trackerRejectedContract(error: unknown): boolean {
  return trackerErrorCode(error) === "BAD_REQUEST";
}
