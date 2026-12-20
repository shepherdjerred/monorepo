import { expect, test } from "vitest";
import * as Sentry from "@sentry/bun";
import { z } from "zod";
import { reportWorkflowTaskFailureToErrors } from "#activities/maintenance/workflow-failure/workflow-task-failures.ts";
import { reportActivityFailure } from "./activity-errors.ts";
import { sanitizeWorkerError } from "./sanitize-error.ts";

test("removes dynamic transaction names", () => {
  expect(
    sanitizeWorkerError({ type: undefined, transaction: "private-transaction" })
      .transaction,
  ).toBeUndefined();
});

async function withSanitizedSentryServer(
  projectId: string,
  run: (envelopes: string[]) => Promise<void> | void,
): Promise<void> {
  const envelopes: string[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      envelopes.push(await request.text());
      return new Response("{}");
    },
  });
  try {
    Sentry.init({
      dsn: `http://public@127.0.0.1:${String(server.port)}/${projectId}`,
      defaultIntegrations: false,
      enableOpenTelemetrySetup: false,
      beforeSend: sanitizeWorkerError,
    });
    Sentry.setUser({ email: "secret@example.invalid" });
    Sentry.setTag("secret", "private-tag");
    Sentry.setContext("secret", { value: "private-context" });
    await run(envelopes);
  } finally {
    await Sentry.close(2000);
    await server.stop();
  }
}

test("SDK transport preserves the Activity title and redacts sensitive fields", async () => {
  await withSanitizedSentryServer("1", async (envelopes) => {
    const error = new DOMException("private-timeout", "TimeoutError");
    const runId = "11111111-1111-4111-8111-111111111111";
    await expect(
      reportActivityFailure(
        { activityType: "syncData", attempt: 3, maximumAttempts: 3, runId },
        (message, tags) => {
          Sentry.captureMessage(message, { level: "error", tags });
        },
        async () => {
          throw error;
        },
      ),
    ).rejects.toBe(error);
    Sentry.captureException(new Error("private-exception"));
    await Sentry.flush(2000);
    expect(envelopes).toHaveLength(2);
    const event = z
      .object({
        message: z.string(),
        level: z.string(),
        tags: z.record(z.string(), z.string()),
        fingerprint: z.array(z.string()).optional(),
      })
      .parse(JSON.parse(envelopes[0]?.trim().split("\n").at(-1) ?? ""));
    expect(event).toEqual({
      message: "Temporal activity failed: syncData",
      level: "error",
      tags: { runId, attempt: "3", reason: "timeout" },
    });
    expect(envelopes[1]).toContain("Error details redacted");
    expect(envelopes.join(" ")).not.toMatch(
      /secret@example|private-tag|private-context|private-exception|private-timeout/,
    );
  });
});

test("drops malformed Activity tags and preserves valid diagnostics only for reports with an Activity title", () => {
  const tags = {
    runId: "private-run-id",
    attempt: "2147483648",
    reason: "database-conflict",
    workflowId: "private-workflow",
    private: "private-tag-value",
  };
  expect(
    sanitizeWorkerError({
      type: undefined,
      message: "Temporal activity failed: syncData",
      tags,
    }).tags,
  ).toEqual({ reason: "database-conflict" });
  expect(
    sanitizeWorkerError({
      type: undefined,
      message: "private-failure",
      tags,
    }).tags,
  ).toBeUndefined();
});

test("SDK transport forwards deduplicated Workflow Task failure metadata while stripping secrets", async () => {
  await withSanitizedSentryServer("12", async (envelopes) => {
    const failure = {
      temporalNamespace: "prod" as const,
      workflowId: "agent-task-123",
      runId: "11111111-1111-4111-8111-111111111111",
      workflowType: "agentTaskWorkflow",
      taskQueue: "monorepo-workflows",
      cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
    };
    reportWorkflowTaskFailureToErrors(failure);
    reportWorkflowTaskFailureToErrors(failure);
    reportWorkflowTaskFailureToErrors({
      ...failure,
      runId: "22222222-2222-4222-8222-222222222222",
    });
    await Sentry.flush(2000);

    expect(envelopes).toHaveLength(3);
    const events = envelopes.map((raw) =>
      z
        .object({
          event_id: z.string(),
          message: z.string(),
          fingerprint: z.array(z.string()).optional(),
          tags: z.record(z.string(), z.string()).optional(),
        })
        .parse(JSON.parse(raw.trim().split("\n").at(-1) ?? "")),
    );
    expect(events[0]?.event_id).toBe(events[1]?.event_id);
    expect(events[0]?.event_id).not.toBe(events[2]?.event_id);
    expect(events[0]?.message).toBe(
      "Temporal workflow task failed: agentTaskWorkflow (WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR)",
    );
    expect(events[0]?.tags).toEqual({
      temporalNamespace: "prod",
      workflowType: "agentTaskWorkflow",
      workflowId: "agent-task-123",
      runId: "11111111-1111-4111-8111-111111111111",
      taskQueue: "monorepo-workflows",
      cause: "WORKFLOW_TASK_FAILED_CAUSE_NON_DETERMINISTIC_ERROR",
    });
    expect(envelopes.join(" ")).not.toMatch(
      /secret@example|private-tag|private-context/,
    );
  });
});
