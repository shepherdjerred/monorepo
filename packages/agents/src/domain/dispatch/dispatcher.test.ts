import { describe, expect, it, vi } from "vitest";
import {
  AgentRecordSchema,
  type AgentLinkSummary,
  type AgentRecord,
  type WorkerVitalsRecord,
} from "#shared/contract.ts";
import {
  DISPATCH_PROVIDERS,
  type EnqueueDispatchInput,
  type ProviderQuotaSnapshot,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import { DispatchController } from "#domain/dispatch/dispatcher.ts";
import {
  createQueuedAssignment,
  isActiveAssignmentStatus,
  type AssignmentUpdatePatch,
  type DispatchAgentsPort,
  type DispatchAssignmentsPort,
  type StoredAssignment,
} from "#domain/dispatch/ports.ts";
import { buildAssignmentPrompt } from "#domain/dispatch/prompt-builder.ts";
import type {
  ExecutionRuntime,
  RuntimeWorkerConfig,
  StartRunInput,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";

const T0 = new Date("2026-12-22T12:00:00.000Z");

const WORKER_A: RuntimeWorkerConfig = {
  id: "karpathy",
  host: "karpathy.tailnet",
  user: "jerred",
  port: 22,
  platform: "linux",
  repoRoot: "/home/jerred/monorepo",
};

const WORKER_B: RuntimeWorkerConfig = {
  id: "jobs",
  host: "jobs.tailnet",
  user: "jerred",
  port: 22,
  platform: "linux",
  repoRoot: "/home/jerred/monorepo",
};

const NULL_AGENT_RECORD_FIELDS = [
  "parentKey",
  "launchId",
  "harnessVersion",
  "executable",
  "model",
  "effort",
  "sessionId",
  "sessionFile",
  "sessionLink",
  "brimSessionId",
  "costProvenance",
  "herdrCoreId",
  "hcTerminal",
  "hcAddress",
  "herdrSpace",
  "herdrSpaceName",
  "herdrTab",
  "herdrTabName",
  "herdrPane",
  "terminalState",
] as const;

function defaultQuotas(): ProviderQuotaSnapshot[] {
  return DISPATCH_PROVIDERS.map((provider) => ({
    provider,
    remainingPct: 100,
    fiveHourUsedPct: null,
    weeklyUsedPct: null,
    resetsAt: null,
    exhausted: false,
  }));
}

function createFakeAssignmentsStore(): DispatchAssignmentsPort {
  const rows = new Map<string, StoredAssignment>();
  const findActive = (issue: string) =>
    [...rows.values()].find(
      (r) => r.issueIdentifier === issue && isActiveAssignmentStatus(r.status),
    ) ?? null;

  return {
    enqueue(input: EnqueueDispatchInput, runtimeKind: string, now: Date) {
      const existing = findActive(input.issueIdentifier);
      if (existing !== null) {
        return Promise.resolve({ assignment: { ...existing }, created: false });
      }
      const created = createQueuedAssignment(input, runtimeKind, now);
      rows.set(created.id, created);
      return Promise.resolve({ assignment: { ...created }, created: true });
    },
    getById: (id) => Promise.resolve(rows.get(id) ?? null),
    getActiveByIssue: (issue) => Promise.resolve(findActive(issue)),
    listByIssue: (issue) =>
      Promise.resolve(
        [...rows.values()]
          .filter((r) => r.issueIdentifier === issue)
          .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt)),
      ),
    getActiveByIssues(issues) {
      const out: Record<string, StoredAssignment> = {};
      for (const issue of issues) {
        const active = findActive(issue);
        if (active !== null) out[issue] = active;
      }
      return Promise.resolve(out);
    },
    listActive: () =>
      Promise.resolve(
        [...rows.values()].filter((r) => isActiveAssignmentStatus(r.status)),
      ),
    listRecent: (limit) =>
      Promise.resolve(
        [...rows.values()]
          .toSorted((a, b) => b.createdAt.localeCompare(a.createdAt))
          .slice(0, limit),
      ),
    update(id: string, patch: AssignmentUpdatePatch, now: Date) {
      const existing = rows.get(id);
      if (existing === undefined) return Promise.resolve(null);
      const next: StoredAssignment = {
        ...existing,
        status: patch.status ?? existing.status,
        provider:
          patch.provider === undefined ? existing.provider : patch.provider,
        workerMachine:
          patch.workerMachine === undefined
            ? existing.workerMachine
            : patch.workerMachine,
        sessionRef:
          patch.sessionRef === undefined
            ? existing.sessionRef
            : patch.sessionRef,
        workspaceRef:
          patch.workspaceRef === undefined
            ? existing.workspaceRef
            : patch.workspaceRef,
        branch: patch.branch === undefined ? existing.branch : patch.branch,
        prNumber:
          patch.prNumber === undefined ? existing.prNumber : patch.prNumber,
        prUrl: patch.prUrl === undefined ? existing.prUrl : patch.prUrl,
        questionSummary:
          patch.questionSummary === undefined
            ? existing.questionSummary
            : patch.questionSummary,
        lastError:
          patch.lastError === undefined ? existing.lastError : patch.lastError,
        dispatchedAt:
          patch.dispatchedAt === undefined
            ? existing.dispatchedAt
            : (patch.dispatchedAt?.toISOString() ?? null),
        completedAt:
          patch.completedAt === undefined
            ? existing.completedAt
            : (patch.completedAt?.toISOString() ?? null),
        updatedAt: now.toISOString(),
      };
      rows.set(id, next);
      return Promise.resolve({ ...next });
    },
    cancel(id: string, reason: string, now: Date) {
      const existing = rows.get(id);
      if (
        existing === undefined ||
        !isActiveAssignmentStatus(existing.status)
      ) {
        return Promise.resolve(null);
      }
      const next: StoredAssignment = {
        ...existing,
        status: "cancelled",
        lastError: reason,
        completedAt: now.toISOString(),
        updatedAt: now.toISOString(),
      };
      rows.set(id, next);
      return Promise.resolve({ ...next });
    },
  };
}

function createFakeAgentsPort(now: Date) {
  const vitals = new Map<string, WorkerVitalsRecord>(
    ["karpathy", "jobs"].map((id) => [
      id,
      {
        machineId: id,
        hostname: id,
        platform: "linux",
        cpuUtilPct: 15,
        cpuCores: 16,
        memoryUsedPct: 35,
        freeMemoryMb: 32_000,
        onBattery: false,
        observedAt: now.toISOString(),
        lastDispatchedAt: null,
        updatedAt: now.toISOString(),
      },
    ]),
  );
  const items: AgentRecord[] = [];
  const topLinksByKey: Record<string, AgentLinkSummary[]> = {};

  const port: DispatchAgentsPort = {
    listWorkerVitals: () => Promise.resolve([...vitals.values()]),
    touchWorkerDispatchedAt(machineId, dispatchedAt) {
      const existing = vitals.get(machineId);
      if (existing !== undefined) {
        vitals.set(machineId, {
          ...existing,
          lastDispatchedAt: dispatchedAt.toISOString(),
          updatedAt: dispatchedAt.toISOString(),
        });
      }
      return Promise.resolve();
    },
    listAgents: () =>
      Promise.resolve({
        items,
        total: items.length,
        nextCursor: null,
        countsByKey: {},
        topLinksByKey,
        prioritiesByKey: {},
        usageByKey: {},
      }),
  };

  return {
    port,
    addPrAgent(issueIdentifier: string, prNumber: number) {
      const key = `claude-code:${issueIdentifier.toLowerCase()}`;
      const iso = now.toISOString();
      const emptyFields = Object.fromEntries(
        NULL_AGENT_RECORD_FIELDS.map((field) => [field, null]),
      );
      items.push(
        AgentRecordSchema.parse({
          ...emptyFields,
          id: crypto.randomUUID(),
          key,
          kind: "agent",
          name: `${issueIdentifier} agent`,
          initiator: "machine",
          hostname: "karpathy",
          machineId: "karpathy",
          platform: "linux",
          harness: "claude-code",
          status: "ended",
          startedAt: iso,
          lastHeartbeatAt: iso,
          lastActivityAt: iso,
          endedAt: iso,
          exitReason: "ended",
          seenCount: 1,
          firstMetadata: {},
          metadata: { herdrIssue: issueIdentifier },
          createdAt: iso,
          updatedAt: iso,
        }),
      );
      topLinksByKey[key] = [
        {
          kind: "tracker_issue",
          role: "primary",
          refId: issueIdentifier,
          title: null,
          url: null,
          status: null,
        },
        {
          kind: "pr",
          role: "authored",
          refId: `shepherdjerred/monorepo#${String(prNumber)}`,
          title: null,
          url: `https://github.com/shepherdjerred/monorepo/pull/${String(prNumber)}`,
          status: "open",
        },
      ];
    },
  };
}

function createFakeRuntime() {
  let probeResults: WorkerProbeResult[] = [
    {
      workerId: "karpathy",
      reachable: true,
      checkedAt: T0.toISOString(),
      liveSessions: [],
      error: null,
    },
    {
      workerId: "jobs",
      reachable: true,
      checkedAt: T0.toISOString(),
      liveSessions: [],
      error: null,
    },
  ];
  let seq = 0;

  const runtime: ExecutionRuntime = {
    kind: "herdr",
    probeWorkers: vi.fn(() => Promise.resolve(probeResults)),
    startRun: vi.fn((input: StartRunInput) => {
      seq += 1;
      return Promise.resolve({
        ok: true,
        sessionRef: `${input.worker.id}/t${String(seq)}`,
        workspaceRef: `/tmp/wt-${String(seq)}`,
        branch: `dispatch/${input.issueIdentifier.toLowerCase()}`,
        worktreePath: `/tmp/wt-${String(seq)}`,
        error: null,
      });
    }),
    deliverGuidance: vi.fn(() =>
      Promise.resolve({ delivered: true, error: null }),
    ),
    stopRun: vi.fn(() => Promise.resolve({ ok: true, error: null })),
    takeOver: vi.fn(() => Promise.resolve({ ok: true, error: null })),
  };

  return {
    runtime,
    setProbes(next: WorkerProbeResult[]) {
      probeResults = next;
    },
  };
}

function createHarness(options?: {
  readonly workers?: readonly RuntimeWorkerConfig[];
  readonly enabled?: boolean;
  readonly now?: () => Date;
}) {
  const agents = createFakeAgentsPort(T0);
  const assignments = createFakeAssignmentsStore();
  const fake = createFakeRuntime();
  const controller = new DispatchController({
    assignments,
    agents: agents.port,
    runtime: fake.runtime,
    quotas: {
      listQuotas: () => Promise.resolve(defaultQuotas()),
      measureQuotas: () => Promise.resolve(defaultQuotas()),
    },
    forumLeases: { listLeases: () => Promise.resolve([]) },
    workers: options?.workers ?? [WORKER_A],
    enabled: options?.enabled ?? true,
    now: options?.now ?? (() => T0),
  });
  return { agents, assignments, fake, controller };
}

describe("buildAssignmentPrompt", () => {
  it("includes issue details, note, Tracker guidance rule, and git-spice delivery rule", () => {
    const prompt = buildAssignmentPrompt({
      issueIdentifier: "AI-404",
      issueTitle: "Build dispatch controller",
      issueDescription: "Implement Phase 3 control plane.",
      note: "Prefer strict types.",
      resourceLocks: ["test-postgres"],
    });
    expect(prompt).toContain("AI-404");
    expect(prompt).toContain("Build dispatch controller");
    expect(prompt).toContain("Implement Phase 3 control plane.");
    expect(prompt).toContain("Prefer strict types.");
    expect(prompt).toContain("test-postgres");
    expect(prompt).toContain(
      "post a clear question comment on the Tracker issue",
    );
    expect(prompt).toContain("git-spice");
    expect(prompt).toContain("ci-driver");
  });
});

describe("DispatchController queueing, guidance, and takeOver", () => {
  it("enqueues idempotently on active issue and allows re-enqueue after cancel", async () => {
    const { controller } = createHarness();

    const first = await controller.enqueue({
      issueIdentifier: "AI-101",
      issueTitle: "First",
      provider: "auto",
    });
    expect(first.created).toBe(true);
    expect(first.assignment.status).toBe("queued");

    const dup = await controller.enqueue({
      issueIdentifier: "AI-101",
      issueTitle: "Duplicate",
      provider: "auto",
    });
    expect(dup.created).toBe(false);
    expect(dup.assignment.id).toBe(first.assignment.id);

    const cancelled = await controller.cancel({
      issueIdentifier: "AI-101",
      reason: "no longer needed",
    });
    expect(cancelled.cancelled).toBe(true);
    expect(cancelled.assignment?.status).toBe("cancelled");

    const second = await controller.enqueue({
      issueIdentifier: "AI-101",
      issueTitle: "Retry",
      provider: "auto",
    });
    expect(second.created).toBe(true);
    expect(second.assignment.id).not.toBe(first.assignment.id);

    const history = await controller.forIssue("AI-101");
    expect(history.assignment?.id).toBe(second.assignment.id);
    expect(history.history).toHaveLength(2);
  });

  it("stops the session on cancel, says when it could not, and leaves pr_ready alone", async () => {
    const { assignments, fake, controller } = createHarness();
    const start = async (issueIdentifier: string) => {
      const { assignment } = await controller.enqueue({
        issueIdentifier,
        provider: "auto",
      });
      await controller.tick();
      return assignment.id;
    };

    await start("AI-111");
    const stopped = await controller.cancel({ issueIdentifier: "AI-111" });
    expect(stopped.assignment?.lastError).toBe("cancelled");
    expect(fake.runtime.stopRun).toHaveBeenCalledTimes(1);

    await start("AI-112");
    vi.mocked(fake.runtime.stopRun).mockResolvedValueOnce({
      ok: false,
      error: "worker offline",
    });
    const orphaned = await controller.cancel({ issueIdentifier: "AI-112" });
    expect(orphaned.cancelled).toBe(true);
    expect(orphaned.assignment?.status).toBe("cancelled");
    expect(orphaned.assignment?.lastError).toContain("worker offline");

    const ready = await start("AI-113");
    await assignments.update(ready, { status: "pr_ready" }, T0);
    await controller.cancel({ issueIdentifier: "AI-113" });
    expect(fake.runtime.stopRun).toHaveBeenCalledTimes(2);
  });

  it("skips tick when disabled", async () => {
    const { controller } = createHarness({ enabled: false });
    const result = await controller.tick();
    expect(result).toEqual({
      skipped: true,
      reason: "dispatcher_disabled",
      dispatched: [],
      reconciled: 0,
      errors: [],
    });
  });

  it("delivers guidance, transitions needs_human -> running, and supports takeOver", async () => {
    const { assignments, fake, controller } = createHarness();

    const { assignment } = await controller.enqueue({
      issueIdentifier: "AI-301",
      provider: "auto",
    });
    await controller.tick();
    await assignments.update(
      assignment.id,
      { status: "needs_human", questionSummary: "Pick option A or B?" },
      T0,
    );

    const delivered = await controller.deliverGuidance({
      issueIdentifier: "AI-301",
      author: "jerred",
      body: "Go with option A.",
    });
    expect(delivered).toEqual({
      delivered: true,
      assignmentId: assignment.id,
      status: "running",
      error: null,
    });

    const after = await controller.forIssue("AI-301");
    expect(after.assignment?.status).toBe("running");
    expect(after.assignment?.questionSummary).toBeNull();

    const took = await controller.takeOver({ issueIdentifier: "AI-301" });
    expect(took.ok).toBe(true);
    expect(fake.runtime.takeOver).toHaveBeenCalledTimes(1);
  });
});

describe("DispatchController tick and reconciliation", () => {
  it("sweeps incidents even while the issue queue is disabled", async () => {
    const { fake, controller } = createHarness({ enabled: false });
    const sweepIncidents = vi.fn(() =>
      Promise.resolve({ ok: false as const, error: "unreachable" }),
    );
    Object.assign(fake.runtime, { sweepIncidents });

    const tick = await controller.tick();
    await controller.incidentSweep.settled();

    expect(tick.skipped).toBe(true);
    expect(sweepIncidents).toHaveBeenCalledTimes(1);
  });

  it("dispatches queued items up to maxDispatches, touches lastDispatchedAt, and reconciles vanished runs", async () => {
    let clock = T0;
    const { agents, fake, controller } = createHarness({
      workers: [WORKER_A, WORKER_B],
      now: () => clock,
    });

    await controller.enqueue({
      issueIdentifier: "AI-201",
      issueTitle: "Complex architecture RFC",
      issueEffort: "l",
      provider: "auto",
    });
    await controller.enqueue({
      issueIdentifier: "AI-202",
      issueTitle: "Fix typo in docs",
      issueEffort: "xs",
      provider: "auto",
    });
    await controller.enqueue({
      issueIdentifier: "AI-203",
      issueTitle: "Standard backend fix",
      issueEffort: "m",
      provider: "auto",
    });

    const tick1 = await controller.tick({ maxDispatches: 2 });
    expect(tick1.skipped).toBe(false);
    expect(tick1.dispatched).toHaveLength(2);
    expect(tick1.dispatched[0]?.provider).toBe("claude-code");
    expect(tick1.dispatched[1]?.provider).toBe("grok");
    expect(new Set(tick1.dispatched.map((d) => d.worker)).size).toBe(2);

    const vitals = await agents.port.listWorkerVitals();
    expect(vitals.every((v) => v.lastDispatchedAt === T0.toISOString())).toBe(
      true,
    );

    const byIssues = await controller.forIssues(["AI-201", "AI-202", "AI-203"]);
    expect(byIssues.byIssue["AI-201"]?.status).toBe("running");
    expect(byIssues.byIssue["AI-202"]?.status).toBe("running");
    expect(byIssues.byIssue["AI-203"]?.status).toBe("queued");

    agents.addPrAgent("AI-201", 8123);

    clock = new Date(T0.getTime() + 60_000);
    fake.setProbes([
      {
        workerId: "karpathy",
        reachable: true,
        checkedAt: clock.toISOString(),
        liveSessions: [],
        error: null,
      },
      {
        workerId: "jobs",
        reachable: true,
        checkedAt: clock.toISOString(),
        liveSessions: [],
        error: null,
      },
    ]);

    const tick2 = await controller.tick({ maxDispatches: 1 });
    expect(tick2.reconciled).toBe(2);
    expect(tick2.dispatched).toHaveLength(1);
    expect(tick2.dispatched[0]?.issueIdentifier).toBe("AI-203");

    const ai201 = await controller.forIssue("AI-201");
    expect(ai201.assignment?.status).toBe("pr_ready");
    expect(ai201.assignment?.prNumber).toBe(8123);

    const ai202 = await controller.forIssue("AI-202");
    expect(ai202.assignment).toBeNull();
    expect(ai202.history[0]?.status).toBe("failed");
  });
});
