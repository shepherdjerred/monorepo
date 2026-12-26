import { describe, expect, it, vi } from "vitest";
import { DispatchController } from "#domain/dispatch/dispatcher.ts";
import type { ExecutionRuntime } from "#domain/execution-runtime.ts";
import { InMemoryAssignmentsStore } from "#infrastructure/dispatch/in-memory-assignments.ts";
import { createDefaultQuotaSnapshots } from "#infrastructure/dispatch/llm-gateway-quotas.ts";

const T0 = new Date("2026-12-22T12:00:00.000Z");
const INPUT = { issueIdentifier: "AI-301", provider: "auto" } as const;

function createHarness(hooks: {
  readonly onListQuotas?: (store: InMemoryAssignmentsStore) => Promise<unknown>;
  readonly onStartRun?: (store: InMemoryAssignmentsStore) => Promise<unknown>;
}) {
  const store = new InMemoryAssignmentsStore();
  const startRun = vi.fn<ExecutionRuntime["startRun"]>(async () => {
    await hooks.onStartRun?.(store);
    return {
      ok: true,
      sessionRef: "karpathy/t1",
      workspaceRef: "/tmp/wt-1",
      branch: "dispatch/ai-301",
      worktreePath: "/tmp/wt-1",
      error: null,
    };
  });
  const controller = new DispatchController({
    assignments: store,
    agents: {
      listWorkerVitals: () =>
        Promise.resolve([
          {
            machineId: "karpathy",
            hostname: "karpathy",
            platform: "linux",
            cpuUtilPct: 15,
            cpuCores: 16,
            memoryUsedPct: 35,
            freeMemoryMb: 32_000,
            onBattery: false,
            observedAt: T0.toISOString(),
            lastDispatchedAt: null,
            updatedAt: T0.toISOString(),
          },
        ]),
      touchWorkerDispatchedAt: () => Promise.resolve(),
      listAgents: () => Promise.reject(new Error("unused")),
    },
    runtime: {
      kind: "herdr",
      probeWorkers: () =>
        Promise.resolve([
          {
            workerId: "karpathy",
            reachable: true,
            checkedAt: T0.toISOString(),
            liveSessions: [],
            error: null,
          },
        ]),
      startRun,
      deliverGuidance: () => Promise.resolve({ delivered: true, error: null }),
      stopRun: () => Promise.resolve({ ok: true, error: null }),
    },
    quotas: {
      listQuotas: async () => {
        await hooks.onListQuotas?.(store);
        return createDefaultQuotaSnapshots();
      },
      measureQuotas: () => Promise.resolve(null),
    },
    forumLeases: { listLeases: () => Promise.resolve([]) },
    workers: [
      {
        id: "karpathy",
        host: "karpathy.tailnet",
        user: "jerred",
        port: 22,
        platform: "linux",
        repoRoot: "/home/jerred/monorepo",
      },
    ],
    now: () => T0,
  });
  return { store, controller, startRun };
}

async function cancelActive(store: InMemoryAssignmentsStore) {
  const active = await store.getActiveByIssue(INPUT.issueIdentifier);
  if (active === null) throw new Error("expected an active assignment");
  await store.cancel(active.id, "operator cancelled", T0);
}

describe("dispatch tick against concurrent cancellation", () => {
  it("never starts an assignment cancelled after the tick listed it", async () => {
    const { store, controller, startRun } = createHarness({
      onListQuotas: cancelActive,
    });
    const { assignment } = await controller.enqueue(INPUT);

    const result = await controller.tick();

    expect(startRun).not.toHaveBeenCalled();
    expect(result.dispatched).toEqual([]);
    expect(await store.getById(assignment.id)).toMatchObject({
      status: "cancelled",
    });
  });

  it("reports the session and stays cancelled when cancelled during start", async () => {
    const { store, controller, startRun } = createHarness({
      onStartRun: cancelActive,
    });
    const { assignment } = await controller.enqueue(INPUT);

    const result = await controller.tick();

    expect(startRun).toHaveBeenCalledTimes(1);
    expect(result.dispatched).toEqual([]);
    expect(result.errors.join(" ")).toContain("karpathy/t1");
    expect(result.errors.join(" ")).toContain("was stopped");
    expect(await store.getById(assignment.id)).toMatchObject({
      status: "cancelled",
      sessionRef: "karpathy/t1",
    });
  });
});

describe("InMemoryAssignmentsStore restartPrReady", () => {
  it("replaces only a pr_ready run, and only when asked", async () => {
    const store = new InMemoryAssignmentsStore();
    const restart = { ...INPUT, restartPrReady: true };
    const first = await store.enqueue(INPUT, "herdr", T0);
    expect(await store.enqueue(restart, "herdr", T0)).toMatchObject({
      created: false,
    });

    await store.update(first.assignment.id, { status: "pr_ready" }, T0);
    expect(await store.enqueue(INPUT, "herdr", T0)).toMatchObject({
      created: false,
    });

    const second = await store.enqueue(restart, "herdr", T0);
    expect(second.created).toBe(true);
    expect(second.assignment.status).toBe("queued");
    expect(await store.getById(first.assignment.id)).toMatchObject({
      status: "completed",
    });
  });
});
