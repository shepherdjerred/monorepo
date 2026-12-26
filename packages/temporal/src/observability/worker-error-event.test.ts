import { expect, test } from "vitest";
import * as Sentry from "@sentry/bun";
import { ApplicationFailure } from "@temporalio/activity";
import { ServiceError } from "@temporalio/client";
import { MockActivityEnvironment } from "@temporalio/testing";
import { reportingServerOptions } from "@shepherdjerred/bugsink-config/server";
import { z } from "zod";
import { reportWorkflowTaskFailureToErrors } from "#activities/maintenance/workflow-failure/workflow-task-failures.ts";
import { withSafeCause } from "#activities/media/failure-cause.ts";
import { activityErrorInterceptor } from "./activity-errors.ts";
import { prepareWorkerError } from "./worker-error-event.ts";

const EventSchema = z.object({
  event_id: z.string(),
  message: z.string().optional(),
  fingerprint: z.array(z.string()).optional(),
  tags: z.record(z.string(), z.union([z.string(), z.number()])),
  exception: z
    .object({
      values: z.array(
        z.object({
          type: z.string(),
          value: z.string(),
          stacktrace: z.object({ frames: z.array(z.unknown()) }).optional(),
        }),
      ),
    })
    .optional(),
});
type ReportedEvent = z.infer<typeof EventSchema>;

/** Send events through the real SDK, as a worker does, and read them back. */
async function reportedBy(run: () => unknown): Promise<ReportedEvent[]> {
  const bodies: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      bodies.push(await request.text());
      return new Response("{}");
    },
  });
  try {
    Sentry.init({
      ...reportingServerOptions({
        dsn: `http://public@127.0.0.1:${String(server.port)}/12`,
        environment: "test",
        release: "test",
      }),
      beforeSend: prepareWorkerError,
    });
    await run();
    await Sentry.flush(2000);
  } finally {
    await Sentry.close(2000);
    await server.stop();
  }
  return bodies.map((body) =>
    EventSchema.parse(JSON.parse(body.trim().split("\n").at(-1) ?? "")),
  );
}

const WORKFLOW = {
  workflowExecution: {
    workflowId: "refresh-media-catalog",
    runId: "11111111-1111-4111-8111-111111111111",
  },
  namespace: "prod",
  workflowType: "mediaCatalogWorkflow",
  taskQueue: "media",
};

async function failActivity(run: () => Promise<unknown>): Promise<void> {
  const { context } = new MockActivityEnvironment({
    ...WORKFLOW,
    activityType: "refreshMediaCatalog",
    attempt: 3,
    retryPolicy: { maximumAttempts: 3 },
  });
  const execute = activityErrorInterceptor(context).inbound?.execute;
  if (execute === undefined) throw new Error("Activity interceptor missing");
  await expect(execute({ args: [], headers: {} }, run)).rejects.toThrow();
}

test("an exhausted Activity reports its cause and its workflow", async () => {
  const [event, ...others] = await reportedBy(() =>
    failActivity(() =>
      Promise.reject(
        new Error("Could not save Severance", {
          cause: Object.assign(new Error("deadlock; MEDIA_PASSWORD=aaaa"), {
            severity: "ERROR",
            code: "40P01",
          }),
        }),
      ),
    ),
  );
  expect(others).toEqual([]);
  expect(event?.exception?.values.map(({ value }) => value)).toEqual([
    "deadlock; MEDIA_PASSWORD=[REDACTED]",
    "Could not save Severance",
  ]);
  expect(event?.tags).toMatchObject({
    operation: "refreshMediaCatalog",
    temporalNamespace: "prod",
    workflowType: "mediaCatalogWorkflow",
    workflowId: "refresh-media-catalog",
    runId: "11111111-1111-4111-8111-111111111111",
    taskQueue: "media",
    attempt: 3,
    postgresCode: "40P01",
  });
  expect(event?.fingerprint).toEqual([
    "temporal-activity-failure",
    "refreshMediaCatalog",
    "untyped",
    "40P01",
  ]);
});

test("a wrapper's failure reports the error it replaced", async () => {
  const [event] = await reportedBy(() =>
    failActivity(() =>
      Promise.reject(
        withSafeCause(
          ApplicationFailure.create({
            message: "Media catalog failed",
            type: "CatalogActivityFailure",
          }),
          new RangeError("Season 14 is out of range"),
        ),
      ),
    ),
  );
  expect(event?.exception?.values).toEqual([
    expect.objectContaining({
      type: "RangeError",
      value: "Season 14 is out of range",
      stacktrace: { frames: expect.arrayContaining([expect.anything()]) },
    }),
  ]);
  expect(event?.tags).toMatchObject({ failureType: "CatalogActivityFailure" });
  expect(event?.fingerprint).toEqual([
    "temporal-activity-failure",
    "refreshMediaCatalog",
    "CatalogActivityFailure",
    "RangeError",
  ]);
});

test("an event raised inside an Activity names the Activity", async () => {
  const events = await reportedBy(() =>
    failActivity(() => {
      Sentry.captureException(new Error("skipped one title"), {
        tags: { operation: "sync-title" },
      });
      return Promise.reject(new Error("gave up"));
    }),
  );
  expect(events).toHaveLength(2);
  // The two arrive in either order.
  expect(events.map(({ tags }) => tags)).toContainEqual(
    expect.objectContaining({
      operation: "sync-title",
      activityType: "refreshMediaCatalog",
      workflowId: "refresh-media-catalog",
    }),
  );
});

test("a Temporal client error keeps its message and gRPC status", async () => {
  const [event] = await reportedBy(() =>
    Sentry.captureException(
      new ServiceError("Failed to start Workflow", {
        cause: Object.assign(new Error("14 UNAVAILABLE: no connection"), {
          code: 14,
          details: "no connection",
          metadata: { get: () => [] },
        }),
      }),
      { tags: { component: "schedule-reconciliation" } },
    ),
  );
  expect(event?.tags).toEqual({
    grpcCode: "14",
    component: "schedule-reconciliation",
  });
  expect(event?.exception?.values.map(({ value }) => value)).toEqual([
    "14 UNAVAILABLE: no connection",
    "Failed to start Workflow",
  ]);
});

test("a workflow task failure is sent once per run", async () => {
  const failure = {
    temporalNamespace: "prod" as const,
    workflowId: "agent-task-123",
    runId: "11111111-1111-4111-8111-111111111111",
    workflowType: "agentTaskWorkflow",
    taskQueue: "monorepo-workflows",
    cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
  };
  const events = await reportedBy(() => {
    reportWorkflowTaskFailureToErrors(failure);
    reportWorkflowTaskFailureToErrors(failure);
    reportWorkflowTaskFailureToErrors({
      ...failure,
      runId: "22222222-2222-4222-8222-222222222222",
    });
  });
  expect(events).toHaveLength(3);
  expect(events[0]?.event_id).toBe(events[1]?.event_id);
  expect(events[0]?.event_id).not.toBe(events[2]?.event_id);
  expect(events[0]?.message).toBe(
    "Temporal workflow task failed: agentTaskWorkflow (WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR)",
  );
  expect(events[0]?.tags).toEqual(failure);
});
