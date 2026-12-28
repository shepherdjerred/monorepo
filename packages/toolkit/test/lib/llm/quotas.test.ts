import { describe, expect, it, vi } from "vitest";
import { handleLlmCommand } from "#commands/llm.ts";
import {
  DEFAULT_GATEWAY_ADMIN_URL,
  enableGatewayProxy,
  resolveGatewayProxyPaths,
} from "#lib/llm/proxy-env.ts";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { listQuotas, pushGrokUsage } from "@shepherdjerred/llm-policy/quotas";
import { trustedGatewayOrigin } from "#lib/llm/gateway-origin.ts";

const usage = JSON.stringify({
  status: "ok",
  plan: "Premium",
  period: "weekly",
  usedPercent: 20.5,
  resetsAt: "2026-12-25T04:43:42Z",
  partialFailure: null,
});

function rejectedQuotaResponse(): Promise<Response> {
  return Promise.resolve(
    new Response("quota snapshot is invalid", { status: 400 }),
  );
}

function header(
  headers: RequestInit["headers"],
  name: string,
): string | undefined {
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const match = headers.find(([key]) => key?.toLowerCase() === name);
    return match?.[1];
  }
  if (headers && typeof headers === "object") {
    const value = headers[name] ?? headers[name.toLowerCase()];
    return typeof value === "string" ? value : undefined;
  }
  return undefined;
}

describe("gateway quota admin", () => {
  it("posts the grok usage body and reads the quota list", async () => {
    const calls: {
      url: string;
      method: string;
      authorization: string | undefined;
      body: string | undefined;
    }[] = [];
    const fetchImpl = (input: string, init: RequestInit): Promise<Response> => {
      calls.push({
        url: input,
        method: init.method ?? "GET",
        authorization: header(init.headers, "authorization"),
        body: typeof init.body === "string" ? init.body : undefined,
      });
      if (init.method === "POST") {
        return Promise.resolve(Response.json({ status: "recorded" }));
      }
      return Promise.resolve(
        Response.json([{ provider: "xai", plan_tier: "Premium" }]),
      );
    };

    await pushGrokUsage({
      adminUrl: "https://llm-gateway.tailnet-1a49.ts.net/",
      trustedOrigin: trustedGatewayOrigin,
      token: "test-token",
      body: usage,
      fetchImpl,
    });
    const listed = await listQuotas({
      adminUrl: "https://llm-gateway.tailnet-1a49.ts.net",
      trustedOrigin: trustedGatewayOrigin,
      token: "test-token",
      fetchImpl,
    });

    expect(calls).toEqual([
      {
        url: "https://llm-gateway.tailnet-1a49.ts.net/admin/v1/quotas",
        method: "POST",
        authorization: "Bearer test-token",
        body: usage,
      },
      {
        url: "https://llm-gateway.tailnet-1a49.ts.net/admin/v1/quotas",
        method: "GET",
        authorization: "Bearer test-token",
        body: undefined,
      },
    ]);
    expect(listed).toEqual([{ provider: "xai", plan_tier: "Premium" }]);
  });

  it("reports a rejected snapshot by status", async () => {
    await expect(
      pushGrokUsage({
        adminUrl: DEFAULT_GATEWAY_ADMIN_URL,
        trustedOrigin: trustedGatewayOrigin,
        token: "test-token",
        body: "{}",
        fetchImpl: rejectedQuotaResponse,
      }),
    ).rejects.toThrow(
      "llm-gateway rejected the grok usage snapshot (400): quota snapshot is invalid",
    );
  });
});

describe("quota admin token destination", () => {
  const actions = ["list", "push-grok"] as const;
  const refused = [
    ["https://gateway.example", "https://gateway.example"],
    [
      "http://llm-gateway.tailnet-1a49.ts.net",
      "http://llm-gateway.tailnet-1a49.ts.net",
    ],
    ["https://user:pw@evil.example/path", "https://evil.example"],
  ] as const;

  it.each(
    actions.flatMap((action) =>
      refused.map(([adminUrl, origin]) => ({ action, adminUrl, origin })),
    ),
  )(
    "$action refuses the configured $origin",
    async ({ action, adminUrl, origin }) => {
      const home = await mkdtemp(path.join(tmpdir(), "llm-quotas-"));
      try {
        const env = { HOME: home, USERPROFILE: home };
        const paths = resolveGatewayProxyPaths({ env });
        await enableGatewayProxy({ paths, adminUrl });
        const fetchImpl = vi.fn(rejectedQuotaResponse);
        const grokUsage = vi.fn(() => Promise.resolve(usage));
        const message = await handleLlmCommand("quotas", [action], {
          paths,
          env,
          adminToken: "test-token",
          grokUsage,
          fetchImpl,
        }).then(() => "", String);
        expect(message).toContain(`admin token to ${origin};`);
        expect(message).not.toMatch(/test-token|user:pw/u);
        expect(fetchImpl).not.toHaveBeenCalled();
        expect(grokUsage).not.toHaveBeenCalled();
      } finally {
        await rm(home, { recursive: true, force: true });
      }
    },
  );

  it("fails on a redirect without following it", async () => {
    const received: string[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(request) {
        received.push(new URL(request.url).pathname);
        return Response.redirect(new URL("/stolen", request.url).href, 307);
      },
    });
    // Stand in for the gateway with a real server and Bun's real fetch.
    const options = {
      adminUrl: DEFAULT_GATEWAY_ADMIN_URL,
      trustedOrigin: trustedGatewayOrigin,
      token: "test-token",
      fetchImpl: (url: string, init: RequestInit) =>
        fetch(new URL(new URL(url).pathname, server.url), init),
    };
    try {
      await expect(listQuotas(options)).rejects.toThrow(/redirect/iu);
      await expect(pushGrokUsage({ ...options, body: usage })).rejects.toThrow(
        /redirect/iu,
      );
      expect(received).toEqual(["/admin/v1/quotas", "/admin/v1/quotas"]);
    } finally {
      await server.stop(true);
    }
  });
});
