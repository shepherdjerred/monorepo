import type { FetchLike } from "@shepherdjerred/agent-identity/client";
import { afterEach, describe, expect, test, vi } from "vitest";
import { handlePrioritySubcommand } from "#commands/agent/priority.ts";
import {
  AgentPriorityClient,
  type PriorityState,
} from "#lib/agent/herdr/priority.ts";

const STATE_T16W: PriorityState = {
  coreId: "karpathy",
  terminalId: "t16w",
  priority: "p1",
  ended: false,
  revision: 3,
  updatedAt: "2026-12-20T12:00:00.000Z",
  title: "Connected Agent Graph",
  machineName: "Karpathy",
};

const STATE_T5D: PriorityState = {
  coreId: "macbook",
  terminalId: "t5d",
  priority: "p0",
  ended: false,
  revision: 1,
  updatedAt: "2026-12-20T12:05:00.000Z",
};

afterEach(() => {
  vi.restoreAllMocks();
  process.exitCode = undefined;
});

type RecordedRequest = {
  readonly method: string;
  readonly url: string;
  readonly auth: string | null;
  readonly body: unknown;
};

function makeClient(
  handler: (req: RecordedRequest) => {
    readonly status: number;
    readonly body: unknown;
  },
) {
  const requests: RecordedRequest[] = [];
  const fetchStub: FetchLike = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = new Headers(init?.headers);
    const body =
      typeof init?.body === "string" ? JSON.parse(init.body) : undefined;
    const rec: RecordedRequest = {
      method: init?.method ?? "GET",
      url,
      auth: headers.get("authorization"),
      body,
    };
    requests.push(rec);
    const res = handler(rec);
    return Response.json(res.body, { status: res.status });
  };
  const client = new AgentPriorityClient({
    baseUrl: "https://agents.example.test/",
    token: "dev-token-xyz",
    fetch: fetchStub,
  });
  return { client, requests };
}

describe("AgentPriorityClient", () => {
  test("lists, gets, sets, and clears priorities with base36 terminal IDs and bearer auth", async () => {
    const { client, requests } = makeClient((req) => {
      if (req.method === "GET" && req.url.endsWith("/v1/priorities")) {
        return {
          status: 200,
          body: { version: 1, priorities: [STATE_T5D, STATE_T16W] },
        };
      }
      if (req.method === "GET") {
        return { status: 200, body: { version: 1, state: STATE_T16W } };
      }
      if (req.method === "PUT") {
        return {
          status: 200,
          body: { version: 1, state: { ...STATE_T16W, revision: 4 } },
        };
      }
      return {
        status: 200,
        body: {
          version: 1,
          state: { ...STATE_T16W, priority: null, ended: true, revision: 5 },
        },
      };
    });

    const list = await client.list();
    expect(list).toHaveLength(2);
    expect(list[1]?.terminalId).toBe("t16w");

    const got = await client.get("karpathy", "t16w");
    expect(got.priority).toBe("p1");

    const setRes = await client.set("karpathy", "t16w", {
      priority: "p1",
      title: "Connected Agent Graph",
      machineName: "Karpathy",
      expectedRevision: 3,
    });
    expect(setRes).toEqual({
      applied: true,
      state: { ...STATE_T16W, revision: 4 },
    });

    const clearRes = await client.clear("karpathy", "t16w", {
      expectedRevision: 4,
      ended: true,
    });
    expect(clearRes.applied).toBe(true);
    expect(clearRes.state.priority).toBeNull();
    expect(clearRes.state.ended).toBe(true);

    expect(
      requests.map((r) => `${r.method} ${new URL(r.url).pathname}`),
    ).toEqual([
      "GET /v1/priorities",
      "GET /v1/priorities/karpathy/t16w",
      "PUT /v1/priorities/karpathy/t16w",
      "DELETE /v1/priorities/karpathy/t16w",
    ]);
    for (const req of requests) {
      expect(req.auth).toBe("Bearer dev-token-xyz");
    }
    expect(requests[2]?.body).toEqual({
      priority: "p1",
      title: "Connected Agent Graph",
      machineName: "Karpathy",
      expectedRevision: 3,
    });
    expect(requests[3]?.body).toEqual({
      expectedRevision: 4,
      ended: true,
    });
  });

  test("returns applied: false on 409 conflicts and throws helpful errors on 401 or invalid IDs", async () => {
    const conflict = makeClient(() => ({
      status: 409,
      body: { version: 1, state: STATE_T16W },
    }));
    const res = await conflict.client.set("karpathy", "t16w", {
      priority: "p0",
      expectedRevision: 1,
    });
    expect(res).toEqual({ applied: false, state: STATE_T16W });

    const unauth = makeClient(() => ({
      status: 401,
      body: { version: 1, error: "Bearer credential required" },
    }));
    await expect(unauth.client.list()).rejects.toThrow(/AGENTS_DEVICE_TOKEN/u);

    await expect(
      conflict.client.get("karpathy", "not-a-terminal"),
    ).rejects.toThrow(/Invalid Herdr terminalId/u);
    await expect(
      conflict.client.get("karpathy", `t${"a".repeat(21)}`),
    ).rejects.toThrow(/Invalid Herdr terminalId/u);
    await expect(conflict.client.get("bad/core", "t16w")).rejects.toThrow(
      /Invalid Herdr coreId/u,
    );
  });
});

async function openStubPriorityClient() {
  return {
    list: async () => [],
    get: async () => STATE_T16W,
    set: async () => ({ applied: true, state: STATE_T16W }),
    clear: async () => ({ applied: true, state: STATE_T16W }),
  };
}

describe("toolkit agent priority CLI", () => {
  test("supports list, get, set, and clear with both core/terminal and two-arg forms", async () => {
    const logs: string[] = [];
    vi.spyOn(console, "log").mockImplementation((line) => {
      logs.push(String(line));
    });
    const setCalls: unknown[] = [];
    const clearCalls: unknown[] = [];
    const mockClient = {
      list: async () => [STATE_T5D, STATE_T16W],
      get: async (coreId: string, terminalId: string) => ({
        ...STATE_T16W,
        coreId,
        terminalId,
      }),
      set: async (coreId: string, terminalId: string, input: unknown) => {
        setCalls.push({ coreId, terminalId, input });
        return { applied: true, state: { ...STATE_T16W, coreId, terminalId } };
      },
      clear: async (coreId: string, terminalId: string, input: unknown) => {
        clearCalls.push({ coreId, terminalId, input });
        return {
          applied: false,
          state: { ...STATE_T16W, coreId, terminalId },
        };
      },
    };
    const open = async () => mockClient;

    await handlePrioritySubcommand(
      ["list", "--core", "karpathy", "--json"],
      open,
    );
    expect(JSON.parse(logs[0] ?? "")).toEqual({ priorities: [STATE_T16W] });

    await handlePrioritySubcommand(["get", "macbook/t5d", "--json"], open);
    expect(JSON.parse(logs[1] ?? "")).toEqual({
      state: { ...STATE_T16W, coreId: "macbook", terminalId: "t5d" },
    });

    await handlePrioritySubcommand(
      [
        "set",
        "karpathy/t16w",
        "P1",
        "--title",
        "Graph",
        "--machine",
        "Karpathy",
        "--expected-revision",
        "3",
      ],
      open,
    );
    expect(setCalls[0]).toEqual({
      coreId: "karpathy",
      terminalId: "t16w",
      input: {
        priority: "p1",
        title: "Graph",
        machineName: "Karpathy",
        expectedRevision: 3,
      },
    });
    expect(logs[2]).toContain("karpathy/t16w: p1");

    await handlePrioritySubcommand(
      ["clear", "karpathy", "t16w", "--ended", "--json"],
      open,
    );
    expect(clearCalls[0]).toEqual({
      coreId: "karpathy",
      terminalId: "t16w",
      input: { expectedRevision: undefined, ended: true },
    });
    expect(process.exitCode).toBe(1);
  });

  test("rejects unknown subcommand and invalid priority or revision", async () => {
    await expect(
      handlePrioritySubcommand(["bogus"], openStubPriorityClient),
    ).rejects.toThrow(/Unknown agent priority subcommand/u);
    await expect(
      handlePrioritySubcommand(
        ["set", "karpathy/t16w", "urgent"],
        openStubPriorityClient,
      ),
    ).rejects.toThrow(/Invalid priority/u);
    await expect(
      handlePrioritySubcommand(
        ["set", "karpathy/t16w", "p1", "--expected-revision", "-1"],
        openStubPriorityClient,
      ),
    ).rejects.toThrow(/--expected-revision/u);
  });
});
