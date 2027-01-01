import { afterEach, describe, expect, test } from "vitest";
import { mkdir, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { findActivityReliabilityViolations } from "./check-temporal-reliability.ts";
import { findScriptClientFactoryViolations } from "./check-temporal-reliability-clients.ts";
import {
  findScheduleTimeoutViolations,
  findWorkflowProxyViolations,
} from "./check-temporal-reliability-schedules.ts";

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

  test("rejects hand-rolled setInterval heartbeat loops in activities", async () => {
    const root = await createTempFixture({
      "bad-heartbeat.ts": [
        'import { Context } from "@temporalio/activity";',
        "export async function run(safeHeartbeat: (p: unknown) => void, sendHeartbeat: () => void) {",
        "  const a = setInterval(() => { Context.current().heartbeat({ phase: 'work' }); }, 10_000);",
        "  const b = globalThis.setInterval(() => { safeHeartbeat({ phase: 'work' }); }, 15_000);",
        "  const c = setInterval(sendHeartbeat, 10_000);",
        "  clearInterval(a); clearInterval(b); clearInterval(c);",
        "}",
      ].join("\n"),
    });
    const violations = await findActivityReliabilityViolations([root]);
    expect(violations).toHaveLength(3);
    expect(
      violations.every(
        (v) => v.rule === "activity-hand-rolled-heartbeat-interval",
      ),
    ).toBe(true);
  });

  test("allows withActivityHeartbeat and non-heartbeat setInterval timers, and exempts activity-heartbeat.ts", async () => {
    const root = await createTempFixture({
      "activity-heartbeat.ts": [
        "export function helper(heartbeat: () => void) {",
        "  return setInterval(heartbeat, 30_000);",
        "}",
      ].join("\n"),
      "good-activity.ts": [
        'import { withActivityHeartbeat } from "#activities/activity-heartbeat.ts";',
        "export async function run(beat: () => void, reportProgress: () => void) {",
        "  const progress = setInterval(() => { reportProgress(); }, 15_000);",
        "  try {",
        "    return await withActivityHeartbeat({ intervalMs: 10_000, heartbeat: beat }, async () => 'ok');",
        "  } finally {",
        "    clearInterval(progress);",
        "  }",
        "}",
      ].join("\n"),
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

describe("findWorkflowProxyViolations", () => {
  test("rejects proxyActivities with startToCloseTimeout >= 5m and no heartbeatTimeout", async () => {
    const root = await createTempFixture({
      "long.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'const fiveMin = proxyActivities({ startToCloseTimeout: "5 minutes", retry: { maximumAttempts: 2 } });',
        'const twentyFiveMin = proxyActivities({ startToCloseTimeout: "25 minutes", retry: { maximumAttempts: 1 } });',
        "export { fiveMin, twentyFiveMin };",
      ].join("\n"),
    });
    const violations = await findWorkflowProxyViolations(root);
    expect(violations.map((v) => v.rule)).toEqual([
      "proxy-missing-heartbeat-timeout",
      "proxy-missing-heartbeat-timeout",
    ]);
  });

  test("rejects proxyActivities without retry.maximumAttempts or scheduleToCloseTimeout", async () => {
    const root = await createTempFixture({
      "unbounded.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'const noRetry = proxyActivities({ startToCloseTimeout: "1 minute" });',
        'const noMaxAttempts = proxyActivities({ startToCloseTimeout: "1 minute", retry: { initialInterval: "5 seconds", maximumInterval: "30 seconds" } });',
        'const zeroMaxAttempts = proxyActivities({ startToCloseTimeout: "1 minute", retry: { maximumAttempts: 0 } });',
        "export { noRetry, noMaxAttempts, zeroMaxAttempts };",
      ].join("\n"),
    });
    const violations = await findWorkflowProxyViolations(root);
    expect(violations.map((v) => v.rule)).toEqual([
      "proxy-unbounded-retry",
      "proxy-unbounded-retry",
      "proxy-unbounded-retry",
    ]);
  });

  test("allows bounded proxies, heartbeated >= 5m proxies, scheduleToCloseTimeout, spread options, and fixtures", async () => {
    const root = await createTempFixture({
      "shared-opts.ts": [
        'export const LONG_OPTS = { startToCloseTimeout: "10 minutes", heartbeatTimeout: "2 minutes", retry: { maximumAttempts: 3 } } as const;',
      ].join("\n"),
      "good.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'import { LONG_OPTS } from "./shared-opts.ts";',
        'const short = proxyActivities({ startToCloseTimeout: "2 minutes", retry: { maximumAttempts: 3 } });',
        'const boundedBySchedule = proxyActivities({ startToCloseTimeout: "1 minute", scheduleToCloseTimeout: "3 minutes", retry: { initialInterval: "5 seconds" } });',
        'const spreadLong = proxyActivities({ taskQueue: "q", ...LONG_OPTS });',
        "export { short, boundedBySchedule, spreadLong };",
      ].join("\n"),
      "fixtures/old.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'export const legacy = proxyActivities({ startToCloseTimeout: "10 minutes" });',
      ].join("\n"),
      "replay-fixtures/old.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'export const legacy = proxyActivities({ startToCloseTimeout: "10 minutes" });',
      ].join("\n"),
    });
    await expect(findWorkflowProxyViolations(root)).resolves.toEqual([]);
  });

  test("catches missing heartbeatTimeout inside spread options", async () => {
    const root = await createTempFixture({
      "spread-bad.ts": [
        'import { proxyActivities } from "@temporalio/workflow";',
        'const OPTS = { startToCloseTimeout: "8 minutes", retry: { maximumAttempts: 2 } } as const;',
        'export const bad = proxyActivities({ taskQueue: "q", ...OPTS });',
      ].join("\n"),
    });
    const violations = await findWorkflowProxyViolations(root);
    expect(violations.map((v) => v.rule)).toEqual([
      "proxy-missing-heartbeat-timeout",
    ]);
  });
});

describe("findScriptClientFactoryViolations", () => {
  test("rejects ad-hoc Connection.connect, Connection.lazy, and new Client in scripts (named and namespace imports)", async () => {
    const root = await createTempFixture({
      "bad-named.ts": [
        'import { Client, Connection } from "@temporalio/client";',
        "export async function run() {",
        '  const c1 = await Connection.connect({ address: "localhost:7233" });',
        '  const c2 = Connection.lazy({ address: "localhost:7233" });',
        '  return new Client({ connection: c1 ?? c2, namespace: "prod" });',
        "}",
      ].join("\n"),
      "bad-namespace.ts": [
        'import * as temporal from "@temporalio/client";',
        "export async function run() {",
        '  const connection = await temporal.Connection.connect({ address: "localhost:7233" });',
        '  return new temporal.Client({ connection, namespace: "prod" });',
        "}",
      ].join("\n"),
    });
    const violations = await findScriptClientFactoryViolations([root]);
    expect(violations.map((v) => v.rule)).toEqual([
      "script-ad-hoc-temporal-client",
      "script-ad-hoc-temporal-client",
      "script-ad-hoc-temporal-client",
      "script-ad-hoc-temporal-client",
      "script-ad-hoc-temporal-client",
    ]);
  });

  test("allows canonical client helpers, non-Temporal Client classes, and test files", async () => {
    const root = await createTempFixture({
      "good-script.ts": [
        'import type { Client } from "@temporalio/client";',
        'import { withTemporalClient } from "#client";',
        'import { withTemporalOperatorClient } from "@shepherdjerred/script-kit/temporal-replay.ts";',
        'import { connectIsolatedTemporal, createTemporalClientForConnection } from "#lib/temporal-connection.ts";',
        "export async function run(useClient: (c: Client) => void) {",
        '  await withTemporalClient({ namespace: "prod" }, async (c) => useClient(c));',
        '  await withTemporalOperatorClient({ namespace: "prod" }, async (c) => useClient(c));',
        '  const conn = await connectIsolatedTemporal({ address: "localhost:7233" });',
        '  useClient(createTemporalClientForConnection(conn, "prod"));',
        "}",
      ].join("\n"),
      "good-pg.ts": [
        'import { Client } from "pg";',
        'export const pg = new Client({ connectionString: "postgres://localhost/db" });',
      ].join("\n"),
      "sample.test.ts": [
        'import { Client, Connection } from "@temporalio/client";',
        'export const make = async () => new Client({ connection: await Connection.connect({ address: "localhost:7233" }) });',
      ].join("\n"),
    });
    await expect(findScriptClientFactoryViolations([root])).resolves.toEqual(
      [],
    );
  });
});
