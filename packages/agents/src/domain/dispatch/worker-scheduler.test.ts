import { describe, expect, it } from "vitest";
import type { WorkerVitalsRecord } from "#shared/contract.ts";
import type { AgentAssignmentRecord } from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  RuntimeWorkerConfig,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import { selectWorker } from "#domain/dispatch/worker-scheduler.ts";

const NOW = new Date("2026-12-22T12:00:00.000Z");

const LINUX_A: RuntimeWorkerConfig = {
  id: "karpathy",
  host: "karpathy.tailnet",
  user: "jerred",
  port: 22,
  platform: "linux",
  repoRoot: "/home/jerred/monorepo",
};

const LINUX_B: RuntimeWorkerConfig = {
  id: "jobs",
  host: "jobs.tailnet",
  user: "jerred",
  port: 22,
  platform: "linux",
  repoRoot: "/home/jerred/monorepo",
};

const MACBOOK: RuntimeWorkerConfig = {
  id: "macbook",
  host: "macbook.tailnet",
  user: "jerred",
  port: 22,
  platform: "darwin",
  repoRoot: "/Users/jerred/monorepo",
};

function makeVitals(
  machineId: string,
  overrides: Partial<WorkerVitalsRecord> = {},
): WorkerVitalsRecord {
  return {
    machineId,
    hostname: machineId,
    platform: machineId === "macbook" ? "darwin" : "linux",
    cpuUtilPct: 20,
    cpuCores: 16,
    memoryUsedPct: 40,
    freeMemoryMb: 32_000,
    onBattery: false,
    observedAt: NOW.toISOString(),
    lastDispatchedAt: null,
    updatedAt: NOW.toISOString(),
    ...overrides,
  };
}

function makeProbe(
  workerId: string,
  overrides: Partial<WorkerProbeResult> = {},
): WorkerProbeResult {
  return {
    workerId,
    reachable: true,
    checkedAt: NOW.toISOString(),
    liveSessions: [],
    error: null,
    ...overrides,
  };
}

function makeAssignment(
  overrides: Partial<AgentAssignmentRecord> = {},
): AgentAssignmentRecord {
  return {
    id: "asgn-1",
    issueIdentifier: "AI-100",
    issueTitle: "Test",
    status: "running",
    requestedProvider: "auto",
    provider: "codex",
    requestedWorker: null,
    workerMachine: "karpathy",
    runtimeKind: "herdr",
    sessionRef: "karpathy/t1",
    workspaceRef: "/tmp/wt",
    branch: "ai-100",
    prNumber: null,
    prUrl: null,
    resourceLocks: [],
    questionSummary: null,
    lastError: null,
    requestedBy: null,
    createdAt: NOW.toISOString(),
    updatedAt: NOW.toISOString(),
    dispatchedAt: NOW.toISOString(),
    completedAt: null,
    ...overrides,
  };
}

describe("selectWorker", () => {
  it("skips offline workers based on unreachable probe or stale vitals when no probe", () => {
    const staleAt = new Date(NOW.getTime() - 10 * 60_000).toISOString();
    const vitals = new Map([
      ["karpathy", makeVitals("karpathy")],
      ["jobs", makeVitals("jobs", { observedAt: staleAt })],
      ["macbook", makeVitals("macbook")],
    ]);
    const probes = new Map([
      ["karpathy", makeProbe("karpathy", { reachable: false })],
    ]);

    const result = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: probes,
      activeAssignments: [],
      forumLeases: [],
      now: NOW,
    });
    expect(result.selected?.id).toBe("macbook");
    expect(
      result.evaluations.find((e) => e.worker.id === "karpathy")
        ?.rejectionReason,
    ).toBe("worker_offline");
    expect(
      result.evaluations.find((e) => e.worker.id === "jobs")?.rejectionReason,
    ).toBe("worker_offline");
  });

  it("skips saturated workers with cpu >= 85% or memory >= 90%", () => {
    const vitals = new Map([
      ["karpathy", makeVitals("karpathy", { cpuUtilPct: 85 })],
      ["jobs", makeVitals("jobs", { memoryUsedPct: 90 })],
      ["macbook", makeVitals("macbook", { cpuUtilPct: 30, memoryUsedPct: 50 })],
    ]);
    const result = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      now: NOW,
    });
    expect(result.selected?.id).toBe("macbook");
    expect(
      result.evaluations.find((e) => e.worker.id === "karpathy")
        ?.rejectionReason,
    ).toBe("worker_saturated");
    expect(
      result.evaluations.find((e) => e.worker.id === "jobs")?.rejectionReason,
    ).toBe("worker_saturated");
  });

  it("accounts for warmup dispatches (+15 CPU each within 4m), memory weight, and battery penalty", () => {
    const twoMinAgo = new Date(NOW.getTime() - 2 * 60_000).toISOString();
    const tenMinAgo = new Date(NOW.getTime() - 10 * 60_000).toISOString();
    const vitals = new Map([
      [
        "karpathy",
        makeVitals("karpathy", {
          cpuUtilPct: 20,
          memoryUsedPct: 40,
          onBattery: false,
        }),
      ],
      [
        "jobs",
        makeVitals("jobs", {
          cpuUtilPct: 20,
          memoryUsedPct: 40,
          onBattery: false,
        }),
      ],
      [
        "macbook",
        makeVitals("macbook", {
          cpuUtilPct: 20,
          memoryUsedPct: 40,
          onBattery: true,
        }),
      ],
    ]);
    const assignments = [
      makeAssignment({
        id: "a1",
        workerMachine: "karpathy",
        dispatchedAt: twoMinAgo,
      }),
      makeAssignment({
        id: "a2",
        workerMachine: "karpathy",
        dispatchedAt: twoMinAgo,
      }),
      makeAssignment({
        id: "a3",
        workerMachine: "jobs",
        dispatchedAt: tenMinAgo,
      }),
    ];

    const result = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: assignments,
      forumLeases: [],
      now: NOW,
    });
    // karpathy: 20 + 2*15 + 2*5 = 60 projected, + 10 mem = 70
    // jobs: 20 + 0*15 + 1*5 = 25 projected, + 10 mem = 35
    // macbook: 20 + 10 mem + 15 battery = 45
    // jobs is min (35), macbook is within 15 pts (45 <= 50), both have null lastDispatchedAt -> jobs has lower load
    expect(result.selected?.id).toBe("jobs");
    expect(
      result.evaluations.find((e) => e.worker.id === "karpathy")
        ?.projectedCpuPct,
    ).toBe(60);
  });
});

describe("selectWorker locks, platform, and round-robin", () => {
  it("skips workers holding conflicting resource locks from assignments or forum notices", () => {
    const vitals = new Map([
      ["karpathy", makeVitals("karpathy")],
      ["jobs", makeVitals("jobs")],
      ["macbook", makeVitals("macbook")],
    ]);
    const result = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: [
        makeAssignment({
          workerMachine: "karpathy",
          resourceLocks: ["test-postgres"],
        }),
      ],
      forumLeases: [
        { machineId: "jobs", lock: "test-postgres", noticeIdentifier: "FM-12" },
      ],
      requestedLocks: ["test-postgres"],
      now: NOW,
    });
    expect(result.selected?.id).toBe("macbook");
    expect(
      result.evaluations.find((e) => e.worker.id === "karpathy")
        ?.rejectionReason,
    ).toBe("resource_lock_conflict:test-postgres");
    expect(
      result.evaluations.find((e) => e.worker.id === "jobs")?.rejectionReason,
    ).toBe("resource_lock_conflict:test-postgres");
  });

  it("enforces requiredPlatform and requestedWorker overrides", () => {
    const vitals = new Map([
      ["karpathy", makeVitals("karpathy")],
      ["jobs", makeVitals("jobs")],
      ["macbook", makeVitals("macbook")],
    ]);
    const macOnly = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      requiredPlatform: "darwin",
      now: NOW,
    });
    expect(macOnly.selected?.id).toBe("macbook");

    const explicit = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      requestedWorker: "jobs",
      now: NOW,
    });
    expect(explicit.selected?.id).toBe("jobs");
  });

  it("round-robins among workers within 15 points of min effectiveLoad using oldest lastDispatchedAt", () => {
    const older = new Date(NOW.getTime() - 30 * 60_000).toISOString();
    const newer = new Date(NOW.getTime() - 5 * 60_000).toISOString();
    const vitals = new Map([
      [
        "karpathy",
        makeVitals("karpathy", { cpuUtilPct: 15, lastDispatchedAt: newer }),
      ],
      ["jobs", makeVitals("jobs", { cpuUtilPct: 25, lastDispatchedAt: older })],
    ]);

    // jobs effectiveLoad is 35, karpathy is 25 (diff 10 <= 15) -> jobs wins because older lastDispatchedAt
    const pickOlder = selectWorker({
      workers: [LINUX_A, LINUX_B],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      now: NOW,
    });
    expect(pickOlder.selected?.id).toBe("jobs");

    // null lastDispatchedAt sorts oldest
    vitals.set(
      "macbook",
      makeVitals("macbook", {
        cpuUtilPct: 10,
        memoryUsedPct: 40,
        onBattery: false,
        lastDispatchedAt: null,
      }),
    );
    const pickNull = selectWorker({
      workers: [LINUX_A, LINUX_B, MACBOOK],
      vitalsByMachine: vitals,
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      now: NOW,
    });
    expect(pickNull.selected?.id).toBe("macbook");
  });

  it("finds the vitals of a worker that reports under its computer name", () => {
    const { summaries } = selectWorker({
      workers: [{ ...MACBOOK, id: "desktop", machineId: "jerred-desktop" }],
      vitalsByMachine: new Map([
        [
          "jerred-desktop",
          makeVitals("jerred-desktop", {
            hostname: "Jerred-Desktop",
            memoryUsedPct: 55.7,
          }),
        ],
      ]),
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      now: NOW,
    });
    expect(summaries[0]).toMatchObject({ id: "desktop", memoryUsedPct: 55.7 });
  });

  it("reports memory pressure and vitals age without changing eligibility", () => {
    const observedAt = new Date(NOW.getTime() - 60_000).toISOString();
    const result = selectWorker({
      workers: [MACBOOK, LINUX_A],
      vitalsByMachine: new Map([
        [
          "macbook",
          makeVitals("macbook", { memoryPressure: "critical", observedAt }),
        ],
      ]),
      probesByMachine: new Map(),
      activeAssignments: [],
      forumLeases: [],
      now: NOW,
    });
    expect(result.selected?.id).toBe("macbook");
    expect(result.summaries[0]).toMatchObject({
      memoryPressure: "critical",
      vitalsObservedAt: observedAt,
      saturated: false,
    });
    expect(result.summaries[1]).toMatchObject({
      memoryPressure: null,
      vitalsObservedAt: null,
    });
  });
});
