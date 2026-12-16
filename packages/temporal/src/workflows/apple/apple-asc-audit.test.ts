import { describe, expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import type { AppleAscAuditReport } from "#activities/apple-asc-audit.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { runAppleAscAudit } from "./apple-asc-audit.ts";
import { runWorkflowWithActivityWorker } from "#workflows/test-support.ts";

const SAMPLE_REPORT: AppleAscAuditReport = {
  observedAt: "2026-12-16T14:00:00.000Z",
  certificates: {
    totalActiveCount: 2,
    minDaysUntilExpiry: 120,
    expiringSoon: [],
    developerIdG1CertIds: [],
    developerIdG1CertCount: 0,
  },
  profiles: {
    totalCount: 3,
    invalidProfiles: [],
    invalidProfilesCount: 0,
    expiringSoonProfiles: [],
    expiringSoonProfilesCount: 0,
  },
  bundleIdDrift: {
    missingBundleIds: [],
    missingCapabilities: [],
    unexpectedCapabilities: [],
    totalDriftCount: 0,
  },
};

async function run(activity: () => Promise<AppleAscAuditReport>) {
  const environment = await TestWorkflowEnvironment.createTimeSkipping();
  try {
    return await runWorkflowWithActivityWorker(environment, {
      activityTaskQueue: TASK_QUEUES.INFRA,
      workflowPath: new URL("../index.ts", import.meta.url).pathname,
      activities: { auditAppleAsc: activity },
      execute: () =>
        environment.client.workflow.execute(runAppleAscAudit, {
          args: [],
          taskQueue: TASK_QUEUES.WORKFLOWS,
          workflowId: `test-apple-asc-audit-${crypto.randomUUID()}`,
        }),
    });
  } finally {
    await environment.teardown();
  }
}

describe("runAppleAscAudit", () => {
  test("executes auditAppleAsc on the infra queue and returns the audit report", async () => {
    let calls = 0;
    const result = await run(() => {
      calls += 1;
      return Promise.resolve(SAMPLE_REPORT);
    });
    expect(calls).toBe(1);
    expect(result).toEqual(SAMPLE_REPORT);
  }, 60_000);

  test("retries transient failures up to three attempts and succeeds when recovered", async () => {
    let calls = 0;
    const result = await run(() => {
      calls += 1;
      if (calls < 2) {
        return Promise.reject(new Error("ASC API 503"));
      }
      return Promise.resolve(SAMPLE_REPORT);
    });
    expect(calls).toBe(2);
    expect(result).toEqual(SAMPLE_REPORT);
  }, 60_000);
});
