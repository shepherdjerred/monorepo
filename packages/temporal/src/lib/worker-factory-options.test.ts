import { mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { NativeConnection } from "@temporalio/worker";
import { expect, it, vi } from "vitest";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { createQueueWorker } from "#worker-factory";
import { resolvePrebuiltWorkflowBundlePath } from "#lib/worker-runtime/workflow-worker-factory.ts";

const { create } = vi.hoisted(() => ({
  create: vi.fn(async (options: unknown) => options),
}));
vi.mock("@temporalio/worker", () => ({
  Worker: { create },
  NativeConnection: { connect: async () => ({}) },
}));

it("gives promotion its 17-minute drain, other Activity workers 15 seconds, and Workflow workers none", async () => {
  const options = {
    connection: await NativeConnection.connect(),
    workflowsPath: "/unused",
    workflowUiInterceptorPath: "/unused",
    domainTaggingInterceptorPath: "/unused",
    bootstrap: { namespace: "dev" as const, workerDeployment: undefined },
    temporalTracing: undefined,
  };
  for (const taskQueue of [
    TASK_QUEUES.PROMOTION,
    TASK_QUEUES.PROMOTION_CONTROL,
  ]) {
    await createQueueWorker(
      { kind: "activity", role: "promotion", taskQueue, activities: {} },
      options,
      "dev",
    );
    expect(create).toHaveBeenLastCalledWith(
      expect.objectContaining({ taskQueue, shutdownGraceTime: 17 * 60_000 }),
    );
  }
  await createQueueWorker(
    {
      kind: "activity",
      role: "reports",
      taskQueue: TASK_QUEUES.REPORTS,
      activities: {},
    },
    options,
    "dev",
  );
  expect(create).toHaveBeenLastCalledWith(
    expect.objectContaining({ shutdownGraceTime: 15_000 }),
  );
  await createQueueWorker(
    { kind: "workflow", role: "workflows", taskQueue: TASK_QUEUES.WORKFLOWS },
    options,
    "dev",
  );
  expect(create.mock.calls.at(-1)?.[0]).not.toHaveProperty("shutdownGraceTime");
});

it("uses prebuilt workflowBundle and omits workflowsPath and workflowModules when bundles exist", async () => {
  const bundleDir = await mkdtemp(path.join(os.tmpdir(), "temporal-bundles-"));
  try {
    const workflowsBundle = path.join(bundleDir, "workflows-bundle.js");
    const deliveryBundle = path.join(bundleDir, "delivery-workflows-bundle.js");
    await Bun.write(workflowsBundle, "// workflows bundle");
    await Bun.write(deliveryBundle, "// delivery bundle");

    expect(
      await resolvePrebuiltWorkflowBundlePath("workflows", bundleDir),
    ).toBe(workflowsBundle);
    expect(
      await resolvePrebuiltWorkflowBundlePath("delivery-workflows", bundleDir),
    ).toBe(deliveryBundle);

    const connection = await NativeConnection.connect();
    await createQueueWorker(
      { kind: "workflow", role: "workflows", taskQueue: TASK_QUEUES.WORKFLOWS },
      {
        connection,
        workflowsPath: "/unused/workflows/index.ts",
        workflowUiInterceptorPath: "/unused/ui.ts",
        domainTaggingInterceptorPath: "/unused/domain.ts",
        bootstrap: { namespace: "dev" as const, workerDeployment: undefined },
        temporalTracing: undefined,
        workflowBundleDir: bundleDir,
      },
      "dev",
    );
    const workflowsCall = create.mock.calls.at(-1)?.[0];
    expect(workflowsCall).toEqual(
      expect.objectContaining({
        workflowBundle: { codePath: workflowsBundle },
      }),
    );
    expect(workflowsCall).not.toHaveProperty("workflowsPath");
    expect(workflowsCall).not.toHaveProperty("interceptors");
    expect(workflowsCall).toHaveProperty("sinks.exporter.export");

    await createQueueWorker(
      {
        kind: "workflow",
        role: "delivery-workflows",
        taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
      },
      {
        connection,
        workflowsPath: "/unused/workflows/index.ts",
        workflowUiInterceptorPath: "/unused/ui.ts",
        domainTaggingInterceptorPath: "/unused/domain.ts",
        bootstrap: { namespace: "dev" as const, workerDeployment: undefined },
        temporalTracing: undefined,
        workflowBundleDir: bundleDir,
      },
      "dev",
    );
    const deliveryCall = create.mock.calls.at(-1)?.[0];
    expect(deliveryCall).toEqual(
      expect.objectContaining({
        workflowBundle: { codePath: deliveryBundle },
      }),
    );
    expect(deliveryCall).not.toHaveProperty("workflowsPath");
    expect(deliveryCall).not.toHaveProperty("interceptors");
  } finally {
    await rm(bundleDir, { recursive: true, force: true });
  }
});

it("falls back to workflowsPath and interceptors.workflowModules when prebuilt bundles are absent", async () => {
  const emptyDir = await mkdtemp(
    path.join(os.tmpdir(), "temporal-no-bundles-"),
  );
  try {
    expect(
      await resolvePrebuiltWorkflowBundlePath("workflows", emptyDir),
    ).toBeUndefined();

    await createQueueWorker(
      { kind: "workflow", role: "workflows", taskQueue: TASK_QUEUES.WORKFLOWS },
      {
        connection: await NativeConnection.connect(),
        workflowsPath: "/dev/workflows/index.ts",
        workflowUiInterceptorPath: "/dev/ui.ts",
        domainTaggingInterceptorPath: "/dev/domain.ts",
        bootstrap: { namespace: "dev" as const, workerDeployment: undefined },
        temporalTracing: undefined,
        workflowBundleDir: emptyDir,
      },
      "dev",
    );
    const fallbackCall = create.mock.calls.at(-1)?.[0];
    expect(fallbackCall).toEqual(
      expect.objectContaining({
        workflowsPath: "/dev/workflows/index.ts",
        interceptors: {
          workflowModules: ["/dev/ui.ts", "/dev/domain.ts"],
        },
      }),
    );
    expect(fallbackCall).not.toHaveProperty("workflowBundle");
    expect(fallbackCall).not.toHaveProperty("sinks");
  } finally {
    await rm(emptyDir, { recursive: true, force: true });
  }
});
