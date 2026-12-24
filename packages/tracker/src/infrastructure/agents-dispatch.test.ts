import { describe, expect, it } from "vitest";
import type {
  AgentAssignment,
  DispatchStatus,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import {
  DispatchClientError,
  NOOP_TRACKER_DISPATCH_CLIENT,
  createTrackerDispatchClient,
  createTrackerDispatchClientFromEnv,
} from "./agents-dispatch.ts";

const sampleAssignment: AgentAssignment = {
  id: "asgn-1",
  issueIdentifier: "AI-42",
  issueTitle: "Ship dispatch UI",
  status: "running",
  requestedProvider: "auto",
  provider: "codex",
  requestedWorker: null,
  workerMachine: "karpathy",
  runtimeKind: "herdr",
  sessionRef: "karpathy/t42",
  workspaceRef: "/ws/ai-42",
  branch: "ai-42-dispatch",
  prNumber: null,
  prUrl: null,
  resourceLocks: [],
  questionSummary: null,
  lastError: null,
  requestedBy: "Jerred",
  createdAt: "2026-12-22T20:00:00.000Z",
  updatedAt: "2026-12-22T20:01:00.000Z",
  dispatchedAt: "2026-12-22T20:00:10.000Z",
  completedAt: null,
};

const sampleStatus: DispatchStatus = {
  enabled: true,
  autoIntakeEnabled: false,
  providers: [
    {
      provider: "claude-code",
      remainingPct: 78,
      fiveHourUsedPct: 22,
      weeklyUsedPct: 30,
      resetsAt: null,
      exhausted: false,
    },
  ],
  workers: [
    {
      id: "karpathy",
      label: "Karpathy",
      platform: "linux",
      online: true,
      cpuUtilPct: 42,
      cpuCores: 16,
      memoryUsedPct: 50,
      freeMemoryMb: 16_000,
      onBattery: false,
      activeAgents: 1,
      activeMachineAgents: 1,
      projectedCpuPct: 48,
      activeLocks: [],
      saturated: false,
      lastDispatchedAt: null,
    },
  ],
  activeAssignments: [sampleAssignment],
  recentAssignments: [sampleAssignment],
};

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  if (input instanceof URL) return input.toString();
  return input.url;
}

describe("TrackerDispatchClient", () => {
  it("returns NOOP client when AGENTS_API_URL is unset", async () => {
    const client = createTrackerDispatchClientFromEnv({});
    expect(client.enabled).toBe(false);
    expect(client).toBe(NOOP_TRACKER_DISPATCH_CLIENT);
    const status = await client.status();
    expect(status.enabled).toBe(false);
    expect(await client.forIssue("AI-42")).toEqual({
      assignment: null,
      history: [],
    });
    expect(await client.forIssues(["AI-42"])).toEqual({ byIssue: {} });
    expect(
      await client.deliverGuidance({
        issueIdentifier: "AI-42",
        author: "Jerred",
        body: "Use service label only",
      }),
    ).toMatchObject({ delivered: false });
    await expect(
      client.enqueue({ issueIdentifier: "AI-42", provider: "auto" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(
      client.cancel({ issueIdentifier: "AI-42" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
    await expect(
      client.takeOver({ issueIdentifier: "AI-42" }),
    ).rejects.toMatchObject({ code: "PRECONDITION_FAILED" });
  });

  it("calls dispatch.* tRPC procedures with bearer authorization", async () => {
    const calls: { url: string; method: string; auth: string | null }[] = [];
    const client = createTrackerDispatchClient({
      baseUrl: "https://agents.example.test",
      token: "svc-secret",
      fetch: (input, init) => {
        const url = requestUrl(input);
        const headers = new Headers(init?.headers);
        calls.push({
          url,
          method: init?.method ?? "GET",
          auth: headers.get("authorization"),
        });
        if (url.includes("dispatch.status")) {
          return Promise.resolve(
            Response.json({ result: { data: sampleStatus } }),
          );
        }
        if (url.includes("dispatch.forIssue?")) {
          return Promise.resolve(
            Response.json({
              result: {
                data: {
                  assignment: sampleAssignment,
                  history: [sampleAssignment],
                },
              },
            }),
          );
        }
        if (url.includes("dispatch.forIssues?")) {
          return Promise.resolve(
            Response.json({
              result: { data: { byIssue: { "AI-42": sampleAssignment } } },
            }),
          );
        }
        if (url.includes("dispatch.enqueue")) {
          return Promise.resolve(
            Response.json({
              result: { data: { assignment: sampleAssignment, created: true } },
            }),
          );
        }
        if (url.includes("dispatch.cancel")) {
          return Promise.resolve(
            Response.json({
              result: {
                data: {
                  assignment: { ...sampleAssignment, status: "cancelled" },
                },
              },
            }),
          );
        }
        if (url.includes("dispatch.deliverGuidance")) {
          return Promise.resolve(
            Response.json({
              result: {
                data: {
                  delivered: true,
                  assignmentId: "asgn-1",
                  status: "running",
                  error: null,
                },
              },
            }),
          );
        }
        return Promise.resolve(
          Response.json({
            result: {
              data: { ok: true, assignment: sampleAssignment, error: null },
            },
          }),
        );
      },
    });

    expect(client.enabled).toBe(true);
    const status = await client.status();
    expect(status.workers).toHaveLength(1);
    const single = await client.forIssue("AI-42");
    expect(single.assignment?.id).toBe("asgn-1");
    expect(await client.forIssues([])).toEqual({ byIssue: {} });
    const batch = await client.forIssues(["AI-42"]);
    expect(batch.byIssue["AI-42"]?.id).toBe("asgn-1");
    const enqueued = await client.enqueue({
      issueIdentifier: "AI-42",
      provider: "codex",
    });
    expect(enqueued.created).toBe(true);
    const cancelled = await client.cancel({ issueIdentifier: "AI-42" });
    expect(cancelled.assignment.status).toBe("cancelled");
    const delivered = await client.deliverGuidance({
      issueIdentifier: "AI-42",
      author: "Jerred",
      body: "Go ahead",
      commentId: "comment-1",
    });
    expect(delivered.delivered).toBe(true);
    const tookOver = await client.takeOver({ issueIdentifier: "AI-42" });
    expect(tookOver.ok).toBe(true);

    expect(calls).toHaveLength(7);
    for (const call of calls) {
      expect(call.auth).toBe("Bearer svc-secret");
    }
  });

  it("maps upstream failures into DispatchClientError", async () => {
    const client = createTrackerDispatchClient({
      baseUrl: "https://agents.example.test",
      fetch: () => Promise.reject(new Error("connect ECONNREFUSED")),
    });
    await expect(client.status()).rejects.toBeInstanceOf(DispatchClientError);
    await expect(client.status()).rejects.toMatchObject({
      code: "BAD_GATEWAY",
    });
  });
});
