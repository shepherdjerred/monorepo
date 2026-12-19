import { describe, expect, it } from "vitest";
import { listQuotas, pushGrokUsage } from "#lib/llm/quotas.ts";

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
      adminUrl: "https://gateway.example/",
      token: "test-token",
      body: usage,
      fetchImpl,
    });
    const listed = await listQuotas({
      adminUrl: "https://gateway.example",
      token: "test-token",
      fetchImpl,
    });

    expect(calls).toEqual([
      {
        url: "https://gateway.example/admin/v1/quotas",
        method: "POST",
        authorization: "Bearer test-token",
        body: usage,
      },
      {
        url: "https://gateway.example/admin/v1/quotas",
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
        token: "test-token",
        body: "{}",
        fetchImpl: rejectedQuotaResponse,
      }),
    ).rejects.toThrow(
      "llm-gateway rejected the grok usage snapshot (400): quota snapshot is invalid",
    );
  });
});
