import { ApplicationFailure } from "@temporalio/common";
import { ScheduleOverlapPolicy } from "@temporalio/client";
import { afterEach, describe, expect, it } from "vitest";
import {
  agentsDispatchActivities,
  executeAgentsDispatchTick,
  runAgentsDispatchTickActivity,
} from "./agents-dispatch.ts";
import { infraActivities } from "#activities/index.ts";
import { AGENTS_DISPATCH_TICK_SCHEDULE } from "#schedules/maintenance/agents-dispatch.ts";
import { SCHEDULES } from "#schedules/schedule-definitions.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

function requestUrl(input: string | URL | Request): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

describe("executeAgentsDispatchTick", () => {
  it("posts to /trpc/dispatch.tick and returns dispatched and reconciled counts", async () => {
    let seenUrl = "";
    let seenMethod = "";
    let seenAuth = "";
    let seenBody = "";

    const mockFetch = (
      input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      seenUrl = requestUrl(input);
      seenMethod = init?.method ?? "";
      seenAuth = new Headers(init?.headers).get("authorization") ?? "";
      seenBody = typeof init?.body === "string" ? init.body : "";
      return Promise.resolve(
        Response.json({
          result: {
            data: {
              skipped: false,
              reason: null,
              dispatched: [
                {
                  assignmentId: "asgn-1",
                  issueIdentifier: "AI-1901",
                  provider: "codex",
                  worker: "karpathy",
                },
              ],
              reconciled: 3,
              errors: [],
            },
          },
        }),
      );
    };

    const result = await executeAgentsDispatchTick({
      agentsApiUrl: "https://agents.example.test/",
      agentsToken: "sched-token-123",
      input: { maxDispatches: 4 },
      fetch: mockFetch,
    });

    expect(seenUrl).toBe("https://agents.example.test/trpc/dispatch.tick");
    expect(seenMethod).toBe("POST");
    expect(seenAuth).toBe("Bearer sched-token-123");
    expect(JSON.parse(seenBody)).toEqual({ maxDispatches: 4 });
    expect(result).toEqual({
      skipped: false,
      reason: null,
      dispatched: [
        {
          assignmentId: "asgn-1",
          issueIdentifier: "AI-1901",
          provider: "codex",
          worker: "karpathy",
        },
      ],
      reconciled: 3,
      errors: [],
    });
  });

  it("handles skipped: true responses with empty JSON input body", async () => {
    let seenBody = "";
    const mockFetch = (
      _input: string | URL | Request,
      init?: RequestInit,
    ): Promise<Response> => {
      seenBody = typeof init?.body === "string" ? init.body : "";
      return Promise.resolve(
        Response.json({
          result: {
            data: {
              skipped: true,
              reason: "dispatch disabled by feature flag",
              dispatched: [],
              reconciled: 0,
              errors: [],
            },
          },
        }),
      );
    };

    const result = await executeAgentsDispatchTick({
      agentsApiUrl: "https://agents.example.test",
      agentsToken: "sched-token-123",
      fetch: mockFetch,
    });

    expect(JSON.parse(seenBody)).toEqual({});
    expect(result).toEqual({
      skipped: true,
      reason: "dispatch disabled by feature flag",
      dispatched: [],
      reconciled: 0,
      errors: [],
    });
  });

  it.each([
    [401, "AgentsDispatchAuthorizationError"],
    [403, "AgentsDispatchAuthorizationError"],
    [400, "AgentsDispatchContractError"],
    [404, "AgentsDispatchContractError"],
  ] as const)(
    "throws non-retryable ApplicationFailure on HTTP %d",
    async (status, expectedType) => {
      let caught: unknown;
      try {
        await executeAgentsDispatchTick({
          agentsApiUrl: "https://agents.example.test",
          agentsToken: "bad-token",
          fetch: () => Promise.resolve(new Response("error", { status })),
        });
      } catch (error) {
        caught = error;
      }

      expect(caught).toBeInstanceOf(ApplicationFailure);
      if (!(caught instanceof ApplicationFailure)) {
        throw new TypeError("Expected ApplicationFailure");
      }
      expect(caught.nonRetryable).toBe(true);
      expect(caught.type).toBe(expectedType);
    },
  );

  it("throws a retryable Error on HTTP 503", async () => {
    let caught: unknown;
    try {
      await executeAgentsDispatchTick({
        agentsApiUrl: "https://agents.example.test",
        agentsToken: "sched-token-123",
        fetch: () =>
          Promise.resolve(new Response("service unavailable", { status: 503 })),
      });
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(Error);
    expect(caught).not.toBeInstanceOf(ApplicationFailure);
    if (!(caught instanceof Error)) {
      throw new TypeError("Expected Error");
    }
    expect(caught.message).toContain("HTTP 503");
  });
});

describe("runAgentsDispatchTickActivity bootstrap", () => {
  const originalUrl = Bun.env["AGENTS_API_URL"];
  const originalToken = Bun.env["AGENTS_SCHEDULER_TOKEN"];

  afterEach(() => {
    if (originalUrl === undefined) {
      delete Bun.env["AGENTS_API_URL"];
    } else {
      Bun.env["AGENTS_API_URL"] = originalUrl;
    }
    if (originalToken === undefined) {
      delete Bun.env["AGENTS_SCHEDULER_TOKEN"];
    } else {
      Bun.env["AGENTS_SCHEDULER_TOKEN"] = originalToken;
    }
  });

  it("throws non-retryable ApplicationFailure when credentials are missing", async () => {
    delete Bun.env["AGENTS_API_URL"];
    delete Bun.env["AGENTS_SCHEDULER_TOKEN"];

    let caught: unknown;
    try {
      await runAgentsDispatchTickActivity();
    } catch (error) {
      caught = error;
    }

    expect(caught).toBeInstanceOf(ApplicationFailure);
    if (!(caught instanceof ApplicationFailure)) {
      throw new TypeError("Expected ApplicationFailure");
    }
    expect(caught.nonRetryable).toBe(true);
    expect(caught.type).toBe("AgentsDispatchBootstrapMissing");
  });
});

describe("agents-dispatch-tick schedule & worker registration", () => {
  it("registers runAgentsDispatchTickActivity on infraActivities", () => {
    expect(infraActivities.runAgentsDispatchTickActivity).toBe(
      agentsDispatchActivities.runAgentsDispatchTickActivity,
    );
  });

  it("declares agents-dispatch-tick in SCHEDULES with expected cadence and policies", () => {
    const schedule = SCHEDULES.find(
      (candidate) => candidate.id === "agents-dispatch-tick",
    );
    expect(schedule).toEqual(AGENTS_DISPATCH_TICK_SCHEDULE);
    expect(schedule).toMatchObject({
      namespace: "prod",
      id: "agents-dispatch-tick",
      workflowType: "runAgentsDispatchTickWorkflow",
      args: [],
      timing: { kind: "interval", every: "2 minutes" },
      taskQueue: TASK_QUEUES.WORKFLOWS,
      overlap: ScheduleOverlapPolicy.SKIP,
      catchupWindow: "5 minutes",
      workflowExecutionTimeout: "2 minutes",
      memo: "Reconcile active agent runs and dispatch queued Tracker issues to Herdr workers",
    });
  });
});
