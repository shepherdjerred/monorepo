import { afterEach, describe, expect, test, vi } from "vitest";
import {
  buildCancelInput,
  formatDispatchCancelled,
  formatDispatchEnqueued,
  formatDispatchQueue,
  handleCancelSubcommand,
  handleDispatchSubcommand,
  handleQueueSubcommand,
  type DispatchClientPort,
} from "#commands/agent/dispatch.ts";
import {
  AgentDispatchClient,
  EnqueueDispatchResultSchema,
  type AgentAssignmentRecord,
  type DispatchStatusResponse,
  type EnqueueDispatchInput,
} from "#lib/agent/dispatch/client.ts";

const NOW_ISO = "2026-12-22T23:00:00.000Z";

function makeAssignment(
  overrides: Partial<AgentAssignmentRecord> = {},
): AgentAssignmentRecord {
  return {
    id: "asgn-001",
    issueIdentifier: "AI-123",
    issueTitle: "Wire dispatch CLI",
    status: "queued",
    requestedProvider: "auto",
    provider: null,
    requestedWorker: null,
    workerMachine: null,
    runtimeKind: "herdr",
    sessionRef: null,
    workspaceRef: null,
    branch: null,
    prNumber: null,
    prUrl: null,
    resourceLocks: [],
    questionSummary: null,
    lastError: null,
    requestedBy: "jerred",
    createdAt: NOW_ISO,
    updatedAt: NOW_ISO,
    dispatchedAt: null,
    completedAt: null,
    ...overrides,
  };
}

const SAMPLE_STATUS: DispatchStatusResponse = {
  enabled: true,
  autoIntakeEnabled: true,
  providers: [
    {
      provider: "claude-code",
      remainingPct: 80,
      fiveHourUsedPct: 20,
      weeklyUsedPct: 35,
      resetsAt: null,
      exhausted: false,
    },
  ],
  workers: [
    {
      id: "karpathy",
      label: "Karpathy",
      platform: "darwin",
      online: true,
      cpuUtilPct: 41.6,
      cpuCores: 16,
      memoryUsedPct: 58.2,
      freeMemoryMb: 24_000,
      memoryPressure: "warn",
      vitalsObservedAt: NOW_ISO,
      onBattery: false,
      activeAgents: 2,
      activeMachineAgents: 1,
      projectedCpuPct: 55,
      activeLocks: ["test-postgres", "docker"],
      saturated: false,
      lastDispatchedAt: NOW_ISO,
    },
    {
      id: "windows",
      label: "Windows",
      platform: "win32",
      online: false,
      cpuUtilPct: null,
      cpuCores: null,
      memoryUsedPct: null,
      freeMemoryMb: null,
      memoryPressure: null,
      vitalsObservedAt: null,
      onBattery: null,
      activeAgents: 0,
      activeMachineAgents: 0,
      projectedCpuPct: null,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
  ],
  activeAssignments: [
    makeAssignment({
      id: "asgn-001",
      issueIdentifier: "AI-123",
      status: "running",
      requestedProvider: "claude-code",
      provider: "claude-code",
      workerMachine: "karpathy",
      branch: "feat/dispatch",
      prNumber: 712,
    }),
    makeAssignment({
      id: "asgn-002",
      issueIdentifier: "AI-456",
      status: "queued",
      requestedProvider: "auto",
      requestedWorker: "macbook",
    }),
  ],
  recentAssignments: [],
};

async function captureLog(run: () => Promise<void>): Promise<string> {
  const lines: string[] = [];
  const spy = vi.spyOn(console, "log").mockImplementation((...args) => {
    lines.push(args.map(String).join(" "));
  });
  try {
    await run();
  } finally {
    spy.mockRestore();
  }
  return lines.join("\n");
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("AgentDispatchClient HTTP transport", () => {
  test("calls dispatch.enqueue, dispatch.status, and dispatch.cancel with bearer auth", async () => {
    const calls: {
      url: string;
      method: string;
      auth: string | null;
      body?: string;
    }[] = [];
    const client = new AgentDispatchClient({
      baseUrl: "https://agents.tailnet-1a49.ts.net/",
      token: "dev-secret-token",
      fetch: async (input, init) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        const headers = new Headers(init?.headers);
        calls.push({
          url,
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
          ...(typeof init?.body === "string" ? { body: init.body } : {}),
        });
        if (url.endsWith("/trpc/dispatch.enqueue")) {
          return Response.json({
            result: {
              data: { assignment: makeAssignment(), created: true },
            },
          });
        }
        if (url.endsWith("/trpc/dispatch.status")) {
          return Response.json({ result: { data: SAMPLE_STATUS } });
        }
        return Response.json({
          result: {
            data: makeAssignment({ status: "cancelled" }),
          },
        });
      },
    });

    const enqueued = await client.enqueue({
      issueIdentifier: "AI-123",
      provider: "codex",
      worker: "karpathy",
      resourceLocks: ["docker"],
      note: "Run browser tests",
    });
    expect(enqueued.created).toBe(true);

    const status = await client.status();
    expect(status.workers).toHaveLength(2);

    const cancelled = await client.cancel({
      issueIdentifier: "AI-123",
      reason: "Superseded",
    });
    expect(
      "status" in cancelled ? cancelled.status : cancelled.assignment?.status,
    ).toBe("cancelled");

    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "POST https://agents.tailnet-1a49.ts.net/trpc/dispatch.enqueue",
      "GET https://agents.tailnet-1a49.ts.net/trpc/dispatch.status",
      "POST https://agents.tailnet-1a49.ts.net/trpc/dispatch.cancel",
    ]);
    expect(calls.every((c) => c.auth === "Bearer dev-secret-token")).toBe(true);
    expect(JSON.parse(calls[0]?.body ?? "{}")).toEqual({
      issueIdentifier: "AI-123",
      provider: "codex",
      worker: "karpathy",
      resourceLocks: ["docker"],
      note: "Run browser tests",
    });
  });
});

describe("toolkit agent dispatch / queue / cancel subcommands", () => {
  test("dispatch enqueues with options and prints crisp summary or JSON", async () => {
    const received: EnqueueDispatchInput[] = [];
    const port: DispatchClientPort = {
      enqueue: async (input) => {
        received.push(input);
        return {
          created: true,
          assignment: makeAssignment({
            id: "asgn-99",
            issueIdentifier: input.issueIdentifier,
            requestedProvider: input.provider ?? "auto",
            provider:
              input.provider === "auto" ? null : (input.provider ?? null),
            requestedWorker: input.worker ?? null,
            workerMachine: input.worker ?? null,
          }),
        };
      },
      status: async () => SAMPLE_STATUS,
      cancel: async () => makeAssignment({ status: "cancelled" }),
    };

    const text = await captureLog(() =>
      handleDispatchSubcommand(
        [
          "AI-321",
          "--provider",
          "claude-code",
          "--worker",
          "karpathy",
          "--lock",
          "test-postgres",
          "--lock",
          "docker",
          "--note",
          "Prioritize CI",
        ],
        async () => port,
      ),
    );
    expect(text).toBe(
      "Queued AI-321 (asgn-99) — provider: claude-code, worker: karpathy",
    );
    expect(received[0]).toEqual({
      issueIdentifier: "AI-321",
      provider: "claude-code",
      worker: "karpathy",
      resourceLocks: ["test-postgres", "docker"],
      note: "Prioritize CI",
    });

    const jsonOut = await captureLog(() =>
      handleDispatchSubcommand(["AI-321", "--json"], async () => port),
    );
    const parsed = EnqueueDispatchResultSchema.parse(JSON.parse(jsonOut));
    expect(parsed.assignment.id).toBe("asgn-99");
    expect(parsed.created).toBe(true);
  });

  test("dispatch rejects missing issue ID, invalid provider, and empty worker or lock", async () => {
    const port: DispatchClientPort = {
      enqueue: async () => ({ created: true, assignment: makeAssignment() }),
      status: async () => SAMPLE_STATUS,
      cancel: async () => makeAssignment({ status: "cancelled" }),
    };

    await expect(
      handleDispatchSubcommand([], async () => port),
    ).rejects.toThrow(/Issue identifier/u);
    await expect(
      handleDispatchSubcommand(
        ["AI-10", "--provider", "invalid-llm"],
        async () => port,
      ),
    ).rejects.toThrow(/Invalid --provider/u);
    await expect(
      handleDispatchSubcommand(["AI-10", "--worker", "   "], async () => port),
    ).rejects.toThrow(/--worker must not be empty/u);
    await expect(
      handleDispatchSubcommand(["AI-10", "--lock", ""], async () => port),
    ).rejects.toThrow(/--lock must not contain empty values/u);
  });

  test("queue prints workers summary, assignments table, empty states, and JSON", async () => {
    const port: DispatchClientPort = {
      enqueue: async () => ({ created: true, assignment: makeAssignment() }),
      status: async () => SAMPLE_STATUS,
      cancel: async () => makeAssignment({ status: "cancelled" }),
    };

    const text = await captureLog(() =>
      handleQueueSubcommand([], async () => port),
    );
    expect(text).toContain("Workers:");
    expect(text).toContain("karpathy");
    expect(text).toContain("online");
    expect(text).toContain("42%");
    expect(text).toContain("58% (warn)");
    expect(text).toContain("test-postgres, docker");
    expect(text).toContain("windows");
    expect(text).toContain("offline");
    expect(text).toContain("AI-123");
    expect(text).toContain("running");
    expect(text).toContain("feat/dispatch (PR#712)");
    expect(text).toContain("AI-456");

    const jsonOut = await captureLog(() =>
      handleQueueSubcommand(["--json"], async () => port),
    );
    expect(JSON.parse(jsonOut)).toEqual(SAMPLE_STATUS);

    const emptyText = formatDispatchQueue({
      enabled: true,
      autoIntakeEnabled: false,
      providers: [],
      workers: [],
      activeAssignments: [],
      recentAssignments: [],
    });
    expect(emptyText).toContain("No workers reported.");
    expect(emptyText).toContain("No active or queued assignments.");
  });

  test("queue reads a server that predates memoryPressure and vitalsObservedAt", async () => {
    const workers = SAMPLE_STATUS.workers.map(
      ({ memoryPressure: _pressure, vitalsObservedAt: _observed, ...worker }) =>
        worker,
    );
    const client = new AgentDispatchClient({
      baseUrl: "https://agents.example",
      fetch: async () =>
        Response.json({ result: { data: { ...SAMPLE_STATUS, workers } } }),
    });
    const text = await captureLog(() =>
      handleQueueSubcommand([], async () => client),
    );
    expect(text).toContain("58%");
    expect(text).not.toContain("58% (");
  });

  test("cancel resolves issue vs assignment ID, supports --reason and --json, and validates target", async () => {
    expect(buildCancelInput("AI-77", "Duplicate")).toEqual({
      issueIdentifier: "AI-77",
      reason: "Duplicate",
    });
    expect(buildCancelInput("asgn-42", undefined)).toEqual({
      assignmentId: "asgn-42",
    });

    const cancelCalls: unknown[] = [];
    const port: DispatchClientPort = {
      enqueue: async () => ({ created: true, assignment: makeAssignment() }),
      status: async () => SAMPLE_STATUS,
      cancel: async (input) => {
        cancelCalls.push(input);
        return {
          cancelled: true,
          assignment: makeAssignment({
            id: "assignmentId" in input ? input.assignmentId : "asgn-77",
            issueIdentifier:
              "issueIdentifier" in input ? input.issueIdentifier : "AI-77",
            status: "cancelled",
          }),
        };
      },
    };

    const text = await captureLog(() =>
      handleCancelSubcommand(
        ["AI-77", "--reason", "Human took over"],
        async () => port,
      ),
    );
    expect(text).toBe("Cancelled AI-77 (asgn-77) — status: cancelled");
    expect(cancelCalls[0]).toEqual({
      issueIdentifier: "AI-77",
      reason: "Human took over",
    });

    const jsonOut = await captureLog(() =>
      handleCancelSubcommand(["asgn-99", "--json"], async () => port),
    );
    expect(JSON.parse(jsonOut)).toMatchObject({
      cancelled: true,
      assignment: { id: "asgn-99", status: "cancelled" },
    });
    expect(cancelCalls[1]).toEqual({ assignmentId: "asgn-99" });

    expect(
      formatDispatchCancelled({ cancelled: false, assignment: null }, "AI-999"),
    ).toBe("No active assignment cancelled for AI-999.");
    expect(
      formatDispatchEnqueued({
        created: false,
        assignment: makeAssignment({ id: "asgn-5", issueIdentifier: "AI-5" }),
      }),
    ).toBe("Queued AI-5 (asgn-5) — provider: auto, worker: auto (existing)");

    await expect(handleCancelSubcommand([], async () => port)).rejects.toThrow(
      /Issue identifier or assignment ID/u,
    );
  });
});
