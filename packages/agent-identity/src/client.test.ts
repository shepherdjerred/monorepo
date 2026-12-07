import { describe, expect, test, vi } from "vitest";
import {
  AGENTS_REGISTRY_PROCEDURES,
  AgentsRegistryClient,
  type AgentsRegistryError,
  type FetchLike,
} from "./client.ts";
import { AGENT_IDENTITY_HEADER, decodeAgentIdentityHeader } from "./schema.ts";

type CapturedRequest = {
  readonly url: string;
  readonly method: string;
  readonly headers: Headers;
  readonly body: unknown;
};

function createMockFetch(
  handler: (request: CapturedRequest, init?: RequestInit) => Promise<Response>,
): { readonly fetch: FetchLike; readonly calls: CapturedRequest[] } {
  const calls: CapturedRequest[] = [];
  const mockFetch: FetchLike = async (input, init) => {
    const url =
      typeof input === "string"
        ? input
        : input instanceof URL
          ? input.toString()
          : input.url;
    const headers = new Headers(init?.headers);
    const bodyText = typeof init?.body === "string" ? init.body : undefined;
    const captured: CapturedRequest = {
      url,
      method: init?.method ?? "GET",
      headers,
      body: bodyText === undefined ? undefined : JSON.parse(bodyText),
    };
    calls.push(captured);
    return handler(captured, init);
  };
  return { fetch: mockFetch, calls };
}

describe("AgentsRegistryClient", () => {
  test("validates baseUrl and normalizes trailing slashes", () => {
    const client = new AgentsRegistryClient({
      baseUrl: "https://agents.tailnet.ts.net///",
      trpcPath: "api/trpc/",
    });
    expect(client.baseUrl).toBe("https://agents.tailnet.ts.net");
    expect(client.trpcPath).toBe("/api/trpc");

    expect(
      () => new AgentsRegistryClient({ baseUrl: "ftp://agents.example.com" }),
    ).toThrow("must use http or https");
  });

  test("sends authenticated tRPC POST mutations for all four registry operations", async () => {
    const mock = createMockFetch(async () =>
      Response.json({ result: { data: { ok: true } } }),
    );
    const client = new AgentsRegistryClient({
      baseUrl: "http://agents.agents.svc.cluster.local:3000",
      token: "registry-secret",
      fetch: mock.fetch,
    });

    const envelope = {
      key: "codex:thread-1",
      kind: "agent" as const,
      name: "codex",
      metadata: { harness: "codex", machineId: "karpathy" },
    };

    expect(
      await client.registerAgent(
        { agent: envelope, status: "active", source: "tracker" },
        { identity: envelope },
      ),
    ).toEqual({ ok: true });

    expect(
      await client.upsertLinks({
        agentKey: "codex:thread-1",
        links: [{ kind: "tracker_issue", ref: "AI-10" }],
        source: "tracker",
      }),
    ).toEqual({ ok: true });

    expect(
      await client.reportWorktree({
        machineId: "karpathy",
        path: "/repo/wt",
        branch: "main",
        agentKey: "codex:thread-1",
      }),
    ).toEqual({ ok: true });

    expect(
      await client.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).toEqual({ ok: true });

    expect(mock.calls).toHaveLength(4);
    expect(mock.calls.map((call) => call.url)).toEqual([
      `http://agents.agents.svc.cluster.local:3000/trpc/${AGENTS_REGISTRY_PROCEDURES.registerAgent}`,
      `http://agents.agents.svc.cluster.local:3000/trpc/${AGENTS_REGISTRY_PROCEDURES.upsertLinks}`,
      `http://agents.agents.svc.cluster.local:3000/trpc/${AGENTS_REGISTRY_PROCEDURES.reportWorktree}`,
      `http://agents.agents.svc.cluster.local:3000/trpc/${AGENTS_REGISTRY_PROCEDURES.markWorktreeRemoved}`,
    ]);

    for (const call of mock.calls) {
      expect(call.method).toBe("POST");
      expect(call.headers.get("authorization")).toBe("Bearer registry-secret");
      expect(call.headers.get("content-type")).toBe("application/json");
    }

    const identityHeader = mock.calls[0]?.headers.get(AGENT_IDENTITY_HEADER);
    expect(identityHeader).not.toBeNull();
    expect(decodeAgentIdentityHeader(identityHeader ?? "")).toEqual(envelope);
  });

  test("omits Authorization header when token is unset or blank", async () => {
    const mock = createMockFetch(async () => Response.json({ accepted: true }));
    const client = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      token: "   ",
      fetch: mock.fetch,
    });
    expect(
      await client.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).toEqual({ accepted: true });
    expect(mock.calls[0]?.headers.get("authorization")).toBeNull();
  });
});

describe("AgentsRegistryClient error handling and bestEffort", () => {
  test("strict mode throws typed AgentsRegistryError for input, network, timeout, tRPC, HTTP, and parse errors", async () => {
    // 1. invalid_input (never calls fetch)
    const fetchSpy = vi.fn<FetchLike>();
    const inputClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: fetchSpy,
    });
    await expect(
      inputClient.upsertLinks({ agentKey: "invalid", links: [] }),
    ).rejects.toMatchObject({
      name: "AgentsRegistryError",
      code: "invalid_input",
      procedure: AGENTS_REGISTRY_PROCEDURES.upsertLinks,
    });
    expect(fetchSpy).not.toHaveBeenCalled();

    // 2. network failure
    const networkClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: async () => {
        throw new TypeError("fetch failed: ECONNREFUSED");
      },
    });
    await expect(
      networkClient.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).rejects.toMatchObject({
      name: "AgentsRegistryError",
      code: "network",
    });

    // 3. timeout
    const timeoutClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      timeoutMs: 25,
      fetch: async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            const reason: unknown = init.signal?.reason;
            reject(
              reason instanceof Error
                ? reason
                : new DOMException("Timed out", "TimeoutError"),
            );
          });
        }),
    });
    await expect(
      timeoutClient.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).rejects.toMatchObject({
      name: "AgentsRegistryError",
      code: "timeout",
    });

    // 4. tRPC error payload
    const trpcClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: async () =>
        Response.json(
          {
            error: {
              message: "Unauthorized",
              code: -32_001,
              data: { code: "UNAUTHORIZED", httpStatus: 401 },
            },
          },
          { status: 401 },
        ),
    });
    await expect(
      trpcClient.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).rejects.toMatchObject({
      name: "AgentsRegistryError",
      code: "trpc",
      status: 401,
      trpcCode: "UNAUTHORIZED",
    });

    // 5. non-tRPC HTTP error
    const httpClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: async () => new Response("Bad Gateway", { status: 502 }),
    });
    await expect(
      httpClient.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).rejects.toMatchObject({
      name: "AgentsRegistryError",
      code: "http",
      status: 502,
    });

    // 6. invalid JSON on 200 OK
    const badJsonClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      fetch: async () => new Response("not-json", { status: 200 }),
    });
    await expect(
      badJsonClient.markWorktreeRemoved({
        machineId: "karpathy",
        path: "/repo/wt",
      }),
    ).rejects.toMatchObject({
      name: "AgentsRegistryError",
      code: "invalid_response",
      status: 200,
    });
  });

  test("bestEffort mode swallows network, timeout, HTTP, and validation failures without throwing", async () => {
    const reported: AgentsRegistryError[] = [];
    const client = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      bestEffort: true,
      timeoutMs: 25,
      onError: (error) => {
        reported.push(error);
      },
      fetch: async () => {
        throw new TypeError("ECONNREFUSED");
      },
    });

    await expect(
      client.registerAgent({
        agent: { key: "codex:t1", kind: "agent", name: "codex" },
      }),
    ).resolves.toBeUndefined();

    await expect(
      client.upsertLinks({ agentKey: "bad-key", links: [] }),
    ).resolves.toBeUndefined();

    expect(reported.map((error) => error.code)).toEqual([
      "network",
      "invalid_input",
    ]);

    // Per-call bestEffort override on a strict client also swallows errors,
    // even if onError itself throws.
    const strictClient = new AgentsRegistryClient({
      baseUrl: "http://127.0.0.1:3000",
      onError: () => {
        throw new Error("logger exploded");
      },
      fetch: async () => new Response("unavailable", { status: 503 }),
    });
    await expect(
      strictClient.reportWorktree(
        { machineId: "karpathy", path: "/repo/wt" },
        { bestEffort: true },
      ),
    ).resolves.toBeUndefined();
  });
});
