import { afterEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findActivityReliabilityViolations } from "./check-temporal-reliability.ts";
import { findScheduleTimeoutViolations } from "./check-temporal-reliability-schedules.ts";

const temporaryDirectories: string[] = [];

afterEach(async () => {
  for (const directory of temporaryDirectories.splice(0)) {
    await rm(directory, { recursive: true, force: true });
  }
});

async function createTempFixture(
  files: Readonly<Record<string, string>>,
): Promise<string> {
  const directory = await mkdtemp(
    path.join(tmpdir(), "temporal-reliability-guard-"),
  );
  temporaryDirectories.push(directory);
  for (const [relativePath, content] of Object.entries(files)) {
    const fullPath = path.join(directory, relativePath);
    await mkdir(path.dirname(fullPath), { recursive: true });
    await Bun.write(fullPath, content);
  }
  return directory;
}

describe("findActivityReliabilityViolations", () => {
  test("rejects cached Temporal client imports/calls and Connection.connect in activities", async () => {
    const root = await createTempFixture({
      "bad-client.ts": [
        'import { createTemporalClient, createTemporalReadClient } from "#client";',
        'import { Connection } from "@temporalio/client";',
        "export async function run() {",
        "  await createTemporalClient();",
        '  await createTemporalReadClient("prod");',
        '  await Connection.connect({ address: "localhost:7233" });',
        "}",
      ].join("\n"),
    });
    const violations = await findActivityReliabilityViolations([root]);
    expect(violations.map((v) => v.rule)).toEqual([
      "activity-shared-temporal-client",
      "activity-shared-temporal-client",
      "activity-shared-temporal-client",
      "activity-shared-temporal-client",
      "activity-shared-temporal-client",
    ]);
  });

  test("rejects namespace-imported Temporal clients and Connection.connect in activities", async () => {
    const root = await createTempFixture({
      "bad-ns-client.ts": [
        'import * as clientModule from "#client";',
        'import * as temporalClient from "@temporalio/client";',
        "export async function run() {",
        "  await clientModule.createTemporalClient();",
        '  await clientModule.createTemporalReadClient("prod");',
        '  await temporalClient.Connection.connect({ address: "localhost:7233" });',
        "}",
      ].join("\n"),
    });
    const violations = await findActivityReliabilityViolations([root]);
    expect(violations.map((v) => v.rule)).toEqual([
      "activity-shared-temporal-client",
      "activity-shared-temporal-client",
      "activity-shared-temporal-client",
    ]);
  });

  test("allows withBoundedTemporalClient and withBoundedTemporalReadClient", async () => {
    const root = await createTempFixture({
      "good-client.ts": [
        'import { withBoundedTemporalClient, withBoundedTemporalReadClient } from "#client";',
        "export async function run() {",
        '  await withBoundedTemporalClient("prod", 30_000, async (c) => c);',
        '  await withBoundedTemporalReadClient("prod", 30_000, async (c) => c);',
        "}",
      ].join("\n"),
    });
    await expect(findActivityReliabilityViolations([root])).resolves.toEqual(
      [],
    );
  });

  test("rejects bare fetch(url), options without signal, one-sided conditional spreads, and unguarded init spreads", async () => {
    const root = await createTempFixture({
      "bad-fetch.ts": [
        "export async function run(url: string, init?: RequestInit, signal?: AbortSignal) {",
        "  await fetch(url);",
        '  await fetch(url, { cache: "no-store" });',
        '  await globalThis.fetch(url, { headers: { accept: "application/json" } });',
        "  await fetch(url, { ...(signal ? { signal } : {}) });",
        '  await fetch(url, { ...init, cache: "no-store" });',
        "}",
      ].join("\n"),
    });
    const violations = await findActivityReliabilityViolations([root]);
    expect(violations).toHaveLength(5);
    expect(violations.every((v) => v.rule === "unbounded-activity-fetch")).toBe(
      true,
    );
  });

  test("allows bounded fetch calls, direct pass-through wrappers, and string literals", async () => {
    const root = await createTempFixture({
      "good-fetch.ts": [
        "export const forward = (url: string, init?: RequestInit) => fetch(url, init);",
        "export const forwardWithSignal = (input: RequestInfo | URL, init?: RequestInit) =>",
        "  fetch(input, { ...init, signal: init?.signal ?? AbortSignal.timeout(15_000) });",
        "export async function bounded(url: string, signal: AbortSignal, fallback: AbortSignal) {",
        "  await fetch(url, { signal: AbortSignal.timeout(15_000) });",
        "  await fetch(url, { signal });",
        "  await fetch(url, { ...(signal ? { signal } : { signal: fallback }) });",
        "  return 'const r = await fetch(\"http://sandbox/tool\");';",
        "}",
      ].join("\n"),
    });
    await expect(findActivityReliabilityViolations([root])).resolves.toEqual(
      [],
    );
  });

  test("exempts test files, test-support files, and testing/ directories", async () => {
    const root = await createTempFixture({
      "sample.test.ts":
        'import { createTemporalClient } from "#client";\nvoid fetch("https://example.com");',
      "sample-test-support.ts": 'void fetch("https://example.com");',
      "testing/harness.ts": 'void fetch("https://example.com");',
    });
    await expect(findActivityReliabilityViolations([root])).resolves.toEqual(
      [],
    );
  });
});

describe("findScheduleTimeoutViolations", () => {
  test("rejects scheduled workflow whose activity startToCloseTimeout exceeds workflowExecutionTimeout", async () => {
    const root = await createTempFixture({
      "index.ts": 'export { fastTick } from "./tick.ts";\n',
      "tick.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'const slow = proxyActivities({ startToCloseTimeout: "25 minutes" });',
        "export async function fastTick() {",
        "  return await slow.observe();",
        "}",
      ].join("\n"),
    });
    const violations = await findScheduleTimeoutViolations({
      schedules: [
        {
          id: "fast-tick",
          workflowType: "fastTick",
          workflowExecutionTimeout: "5 minutes",
        },
      ],
      workflowsIndexFile: path.join(root, "index.ts"),
      workflowsRoot: root,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe(
      "schedule-activity-timeout-exceeds-workflow",
    );
  });

  test("passes when activity startToCloseTimeout fits inside workflowExecutionTimeout or is unused by the scheduled workflow", async () => {
    const root = await createTempFixture({
      "index.ts":
        'import * as mod from "./mod.ts";\nexport const fastTick = mod.fastTick;\n',
      "mod.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'const quick = proxyActivities({ startToCloseTimeout: "2 minutes" });',
        'const longDeployment = proxyActivities({ startToCloseTimeout: "2 hours" });',
        "export async function fastTick() {",
        "  return await quick.ping();",
        "}",
        "export async function longDeploy() {",
        "  return await longDeployment.apply();",
        "}",
      ].join("\n"),
    });
    await expect(
      findScheduleTimeoutViolations({
        schedules: [
          {
            id: "fast-tick",
            workflowType: "fastTick",
            workflowExecutionTimeout: "5 minutes",
          },
        ],
        workflowsIndexFile: path.join(root, "index.ts"),
        workflowsRoot: root,
      }),
    ).resolves.toEqual([]);
  });

  test("parses numeric startToCloseTimeout literals containing underscore separators", async () => {
    const root = await createTempFixture({
      "index.ts": 'export { numericTick } from "./numeric.ts";\n',
      "numeric.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        "const slow = proxyActivities({ startToCloseTimeout: 600_000 });",
        "export async function numericTick() {",
        "  return await slow.run();",
        "}",
      ].join("\n"),
    });
    const violations = await findScheduleTimeoutViolations({
      schedules: [
        {
          id: "numeric-tick",
          workflowType: "numericTick",
          workflowExecutionTimeout: 300_000,
        },
      ],
      workflowsIndexFile: path.join(root, "index.ts"),
      workflowsRoot: root,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe(
      "schedule-activity-timeout-exceeds-workflow",
    );
  });

  test("ignores an unused local proxy variable declared inside a workflow", async () => {
    const root = await createTempFixture({
      "index.ts": 'export { localTick } from "./local.ts";\n',
      "local.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        "export async function localTick() {",
        '  const unusedSlow = proxyActivities({ startToCloseTimeout: "25 minutes" });',
        '  const quick = proxyActivities({ startToCloseTimeout: "2 minutes" });',
        "  void 0;",
        "  return await quick.ping();",
        "}",
      ].join("\n"),
    });
    await expect(
      findScheduleTimeoutViolations({
        schedules: [
          {
            id: "local-tick",
            workflowType: "localTick",
            workflowExecutionTimeout: "5 minutes",
          },
        ],
        workflowsIndexFile: path.join(root, "index.ts"),
        workflowsRoot: root,
      }),
    ).resolves.toEqual([]);
  });

  test("does not misroute a multi-statement workflow that calls an imported helper", async () => {
    const root = await createTempFixture({
      "index.ts":
        'import * as delivery from "./delivery.ts";\nexport const { deliveryTick } = { ...delivery };\n',
      "helper.ts": "export async function helperStep() { return []; }\n",
      "delivery.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'import { helperStep } from "./helper.ts";',
        'const obs = proxyActivities({ startToCloseTimeout: "25 minutes" });',
        "async function runObs() { return await obs.check(); }",
        "export async function deliveryTick() {",
        "  await runObs();",
        "  return await helperStep();",
        "}",
      ].join("\n"),
    });
    const violations = await findScheduleTimeoutViolations({
      schedules: [
        {
          id: "delivery-tick",
          workflowType: "deliveryTick",
          workflowExecutionTimeout: "5 minutes",
        },
      ],
      workflowsIndexFile: path.join(root, "index.ts"),
      workflowsRoot: root,
    });
    expect(violations).toHaveLength(1);
    expect(violations[0]?.rule).toBe(
      "schedule-activity-timeout-exceeds-workflow",
    );
  });

  test.each([
    ["the workflow execution timeout", "", 90_000, 1],
    [
      "scheduleToCloseTimeout",
      'scheduleToCloseTimeout: "80 seconds",',
      300_000,
      1,
    ],
    ["neither deadline", "", 300_000, 0],
  ])(
    "compares an imported retry policy's 95s of backoff with %s",
    async (_name, option, workflowExecutionTimeout, expected) => {
      const root = await createTempFixture({
        "index.ts": 'export { retryTick } from "./retry.ts";\n',
        "policy.ts":
          'export const OUTAGE = { initialInterval: "5 seconds", backoffCoefficient: 2, maximumInterval: "30 seconds", maximumAttempts: 6 } as const;\n',
        "retry.ts": [
          'import { proxyActivities } from "@temporalio/workflow";',
          'import { OUTAGE } from "#workflows/policy.ts";',
          `const job = proxyActivities({ startToCloseTimeout: "1 minute", ${option} retry: OUTAGE });`,
          "export async function retryTick() {",
          "  return await job.run();",
          "}",
        ].join("\n"),
      });
      const violations = await findScheduleTimeoutViolations({
        schedules: [
          {
            id: "retry-tick",
            workflowType: "retryTick",
            workflowExecutionTimeout,
          },
        ],
        workflowsIndexFile: path.join(root, "index.ts"),
        workflowsRoot: root,
      });
      expect(violations.map((violation) => violation.rule)).toEqual(
        Array.from(
          { length: expected },
          () => "schedule-retry-budget-exceeds-deadline",
        ),
      );
    },
  );
});
