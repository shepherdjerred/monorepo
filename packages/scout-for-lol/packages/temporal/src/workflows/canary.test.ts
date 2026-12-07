import { afterEach, beforeEach, expect, test } from "vitest";
import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker, bundleWorkflowCode } from "@temporalio/worker";
import type { WorkflowHandle } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { z } from "zod";
import {
  ScoutBackgroundJobInputSchema,
  ScoutActiveBackgroundJobKindSchema,
  SCOUT_BACKGROUND_JOB_KINDS_V1,
  SCOUT_BACKGROUND_JOB_KINDS_V3,
  ScoutQueueCanaryProbeResultSchema,
  SCOUT_RESERVED_PROBE_QUEUE_CLASSES,
  type ScoutQueueCanaryInput,
  type ScoutQueueCanaryProbeInput,
  type ScoutQueueCanaryProbeResult,
} from "#src/contracts.ts";
import { scoutProbeTaskQueues, scoutTaskQueues } from "#src/identifiers.ts";
import { workflowBundleFor } from "#src/workflows/testing/test-bundle.ts";
import { createScoutWorkerPool } from "./worker-pool.test-fixtures.ts";

let environment: TestWorkflowEnvironment;
const pool = createScoutWorkerPool();
const queues = scoutTaskQueues("dev");
const probeQueues = scoutProbeTaskQueues("dev");
const reservedProbePatch = "scout-queue-canary-reserved-probe-slots";
const workflowsPath = new URL("index.ts", import.meta.url).pathname;
const capabilityPatch = "scout-queue-canary-background-kinds-v4";
type History = Awaited<ReturnType<WorkflowHandle["fetchHistory"]>>;
type LegacyCapabilityVersion = "v1" | "v2" | "v3";

function hasCapabilityPatch(
  history: History,
  patchId = capabilityPatch,
): boolean {
  return (history.events ?? []).some((event) => {
    const marker = event.markerRecordedEventAttributes;
    return (
      marker?.markerName === "core_patch" &&
      Object.values(marker.details ?? {}).some((payloads) =>
        payloads.payloads?.some((payload) => {
          const data: unknown = JSON.parse(
            new TextDecoder().decode(payload.data ?? new Uint8Array()),
          );
          return (
            typeof data === "object" &&
            data !== null &&
            "id" in data &&
            data.id === patchId
          );
        }),
      )
    );
  });
}

function scheduledActivityQueues(history: History): string[] {
  return (history.events ?? []).flatMap((event) => {
    const name = event.activityTaskScheduledEventAttributes?.taskQueue?.name;
    return typeof name === "string" ? [name] : [];
  });
}

/** Compile a retained pre-v4 branch without recording newer patch markers. */
async function legacyWorkflowBundle(version: LegacyCapabilityVersion) {
  const directory = await mkdtemp(path.join(tmpdir(), "scout-canary-legacy-"));
  const loader = path.join(directory, "pre-patch.cjs");
  const keepReservedProbe = version === "v3";
  try {
    await writeFile(
      loader,
      String.raw`module.exports = function(source) {
      const marker = /patched\(\s*["']scout-queue-canary-background-kinds-v[234]["']\s*\)/g;
      const reserved = /patched\(\s*["']scout-queue-canary-reserved-probe-slots["']\s*\)/g;
      if ((source.match(marker) || []).length !== 3) throw Error("Expected exact retained patch boundary");
      if ((source.match(reserved) || []).length !== 1) throw Error("Expected exact reserved-probe patch boundary");
      const version = ${JSON.stringify(version)};
      const keepReservedProbe = ${JSON.stringify(keepReservedProbe)};
      return source
        .replace(reserved, match => keepReservedProbe ? match : "false")
        .replace(marker, match => {
          if (match.includes("v4")) return "false";
          if (match.includes("v3")) return version === "v3" ? match : "false";
          return version === "v1" ? "false" : match;
        });
    };`,
    );
    return await bundleWorkflowCode({
      workflowsPath,
      webpackConfigHook: (config) => {
        config.module ??= {};
        config.module.rules ??= [];
        config.module.rules.push({
          test: /[/\\]canary\.ts$/u,
          enforce: "pre",
          use: [{ loader }],
        });
        return config;
      },
    });
  } finally {
    await rm(directory, { recursive: true });
  }
}

beforeEach(async () => {
  environment = await TestWorkflowEnvironment.createTimeSkipping();
  await pool.start(
    await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: queues.workflow,
      workflowBundle: await workflowBundleFor(workflowsPath),
    }),
  );
  for (const queueClass of [
    "realtime",
    "interactive",
    "background",
    "lake",
    "gateway",
  ] as const) {
    await pool.start(
      await Worker.create({
        connection: environment.nativeConnection,
        taskQueue: queues[queueClass],
        activities: {
          probeQueue: (input: ScoutQueueCanaryProbeInput) =>
            Promise.resolve({
              ...input,
              taskQueue: queues[queueClass],
            }),
        },
      }),
    );
  }
  for (const queueClass of SCOUT_RESERVED_PROBE_QUEUE_CLASSES) {
    await pool.start(
      await Worker.create({
        connection: environment.nativeConnection,
        taskQueue: probeQueues[queueClass],
        activities: {
          probeQueue: (input: ScoutQueueCanaryProbeInput) =>
            Promise.resolve({
              ...input,
              taskQueue: queues[queueClass],
              probeTaskQueue: probeQueues[queueClass],
            }),
        },
      }),
    );
  }
}, 60_000);

afterEach(async () => {
  await pool.drain();
  await environment.teardown();
});

function execute(
  input: ScoutQueueCanaryInput,
): Promise<ScoutQueueCanaryProbeResult[]> {
  return environment.client.workflow.execute("scoutQueueCanaryWorkflow", {
    taskQueue: queues.workflow,
    workflowId: `canary-${input.canaryId}`,
    args: [input],
  });
}

test("reports candidate-compiled capabilities instead of echoing the requested subset", async () => {
  const input = {
    stage: "dev",
    canaryId: "capabilities",
    backgroundJobKinds: ["support-inbox"],
  } as const;
  const handle = await environment.client.workflow.start(
    "scoutQueueCanaryWorkflow",
    {
      taskQueue: queues.workflow,
      workflowId: "canary-capabilities",
      args: [input],
    },
  );
  const results = z
    .array(ScoutQueueCanaryProbeResultSchema)
    .parse(await handle.result());
  expect(results).toHaveLength(4);
  for (const result of results) {
    expect(result.backgroundJobKinds).toEqual(
      ScoutActiveBackgroundJobKindSchema.options,
    );
    expect(result.backgroundJobKinds).toContain("outreach");
    expect(result.backgroundJobKinds).not.toContain("mvp-tally-refresh");
  }
  expect(
    ScoutBackgroundJobInputSchema.safeParse({
      stage: "dev",
      kind: "mvp-tally-refresh",
    }).success,
  ).toBe(true);
  const history = await handle.fetchHistory();
  expect(hasCapabilityPatch(history)).toBe(true);
  expect(hasCapabilityPatch(history, reservedProbePatch)).toBe(true);
  const workflowBundle = await workflowBundleFor(workflowsPath);
  await Worker.runReplayHistory({ workflowBundle }, history);
  for (const kind of ["custom-nights-expiry", "unknown-job"]) {
    expect(
      ScoutBackgroundJobInputSchema.safeParse({ stage: "dev", kind }).success,
    ).toBe(false);
  }
  for (const kind of [
    "custom-nights-expiry",
    "mvp-tally-refresh",
    "unknown-job",
  ]) {
    const invalid = structuredClone(history);
    const started =
      invalid.events?.[0]?.workflowExecutionStartedEventAttributes;
    if (!started) throw new Error("Recorded Workflow input absent");
    started.input = {
      payloads: [
        defaultPayloadConverter.toPayload({
          ...input,
          backgroundJobKinds: [kind],
        }),
      ],
    };
    await expect(
      Worker.runReplayHistory({ workflowBundle }, invalid),
    ).rejects.toThrow();
  }
}, 120_000);

test.each(["v1", "v2", "v3"] as const)(
  "replays a completed retained canary with its original capabilities (%s)",
  async (version) => {
    const retainedKinds =
      version === "v3"
        ? [...SCOUT_BACKGROUND_JOB_KINDS_V3]
        : version === "v2"
          ? SCOUT_BACKGROUND_JOB_KINDS_V1.filter(
              (kind) => kind !== "custom-nights-expiry",
            )
          : [...SCOUT_BACKGROUND_JOB_KINDS_V1];
    await pool.start(
      await Worker.create({
        connection: environment.nativeConnection,
        taskQueue: "legacy-canary",
        workflowBundle: await legacyWorkflowBundle(version),
      }),
    );
    const handle = await environment.client.workflow.start(
      "scoutQueueCanaryWorkflow",
      {
        taskQueue: "legacy-canary",
        workflowId: `canary-legacy-capabilities-${version}`,
        args: [
          {
            stage: "dev",
            canaryId: `legacy-capabilities-${version}`,
            includeGateway: true,
            backgroundJobKinds: retainedKinds,
          },
        ],
      },
    );
    const results = z
      .array(ScoutQueueCanaryProbeResultSchema)
      .parse(await handle.result());
    expect(results).toHaveLength(5);
    for (const result of results)
      expect(result.backgroundJobKinds).toEqual(retainedKinds);
    const history = await handle.fetchHistory();
    expect(hasCapabilityPatch(history)).toBe(false);
    expect(
      hasCapabilityPatch(history, "scout-queue-canary-background-kinds-v3"),
    ).toBe(version === "v3");
    expect(
      hasCapabilityPatch(history, "scout-queue-canary-background-kinds-v2"),
    ).toBe(version === "v2");
    expect(hasCapabilityPatch(history, reservedProbePatch)).toBe(
      version === "v3",
    );
    expect(scheduledActivityQueues(history).toSorted()).toEqual(
      (version === "v3"
        ? [...Object.values(probeQueues), queues.gateway]
        : [
            queues.realtime,
            queues.interactive,
            queues.background,
            queues.lake,
            queues.gateway,
          ]
      ).toSorted(),
    );
    expect(
      history.events?.at(-1)?.workflowExecutionCompletedEventAttributes,
    ).toBeDefined();
    await Worker.runReplayHistory(
      { workflowBundle: await workflowBundleFor(workflowsPath) },
      history,
    );
  },
  120_000,
);

test("preserves the response for histories without the optional capability request", async () => {
  const results = await execute({ stage: "dev", canaryId: "legacy" });
  expect(results).toHaveLength(4);
  for (const result of results)
    expect(result.backgroundJobKinds).toBeUndefined();
}, 30_000);

test("explicitly proves the gateway queue when Customs durability is requested", async () => {
  const results = await execute({
    stage: "dev",
    canaryId: "gateway",
    includeGateway: true,
  });
  expect(results).toHaveLength(5);
  expect(results).toContainEqual({
    stage: "dev",
    canaryId: "gateway",
    includeGateway: true,
    queueClass: "gateway",
    taskQueue: "scout-dev-gateway",
    backgroundJobKinds: undefined,
  });
}, 30_000);

test("probes every work queue from its reserved sibling, never from a work slot", async () => {
  const handle = await environment.client.workflow.start(
    "scoutQueueCanaryWorkflow",
    {
      taskQueue: queues.workflow,
      workflowId: "canary-reserved-probe-slots",
      args: [{ stage: "dev", canaryId: "reserved", includeGateway: true }],
    },
  );
  const results = z
    .array(ScoutQueueCanaryProbeResultSchema)
    .parse(await handle.result());
  expect(results).toHaveLength(5);
  for (const queueClass of SCOUT_RESERVED_PROBE_QUEUE_CLASSES) {
    expect(results).toContainEqual(
      expect.objectContaining({
        queueClass,
        taskQueue: queues[queueClass],
        probeTaskQueue: probeQueues[queueClass],
      }),
    );
  }
  const history = await handle.fetchHistory();
  expect(scheduledActivityQueues(history).toSorted()).toEqual(
    [...Object.values(probeQueues), queues.gateway].toSorted(),
  );
  await Worker.runReplayHistory(
    { workflowBundle: await workflowBundleFor(workflowsPath) },
    history,
  );
}, 30_000);
