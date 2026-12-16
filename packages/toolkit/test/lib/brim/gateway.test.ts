import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterAll, afterEach, describe, expect, it, vi } from "vitest";
import {
  cocoaToMs,
  COCOA_EPOCH_OFFSET_SECONDS,
  UsageSnapshotSchema,
} from "#lib/brim/cache.ts";
import { BrimServiceUnavailableError } from "#lib/brim/errors.ts";
import {
  isoToCocoaSeconds,
  loadGatewayRankingSnapshots,
  mapGatewayProvider,
  mapGatewayQuotasToSnapshots,
  resolveLlmGatewayToken,
  resolveLlmGatewayUrl,
  type GatewayProviderPriority,
  type GatewayQuotaSnapshot,
} from "#lib/brim/gateway.ts";
import { rankSnapshots, withKnownProviders } from "#lib/brim/rank.ts";
import { loadBrimRankingSnapshots } from "#lib/brim/shared.ts";

const ORIGINAL_FETCH = globalThis.fetch;
const ORIGINAL_GATEWAY_URL = Bun.env["LLM_GATEWAY_URL"];
const ORIGINAL_GATEWAY_TOKEN = Bun.env["LLM_GATEWAY_ADMIN_TOKEN"];
const ORIGINAL_HOME = Bun.env["HOME"];
const ORIGINAL_USERPROFILE = Bun.env["USERPROFILE"];
const ORIGINAL_SHARED_PROVIDERS = Bun.env["BRIM_SERVICE_SHARED_PROVIDERS"];

const tempDir = await mkdtemp(path.join(tmpdir(), "brim-gateway-"));

afterAll(async () => {
  await rm(tempDir, { recursive: true, force: true });
});

afterEach(() => {
  globalThis.fetch = ORIGINAL_FETCH;
  if (ORIGINAL_GATEWAY_URL === undefined) delete Bun.env["LLM_GATEWAY_URL"];
  else Bun.env["LLM_GATEWAY_URL"] = ORIGINAL_GATEWAY_URL;
  if (ORIGINAL_GATEWAY_TOKEN === undefined) {
    delete Bun.env["LLM_GATEWAY_ADMIN_TOKEN"];
  } else {
    Bun.env["LLM_GATEWAY_ADMIN_TOKEN"] = ORIGINAL_GATEWAY_TOKEN;
  }
  if (ORIGINAL_HOME === undefined) delete Bun.env["HOME"];
  else Bun.env["HOME"] = ORIGINAL_HOME;
  if (ORIGINAL_USERPROFILE === undefined) delete Bun.env["USERPROFILE"];
  else Bun.env["USERPROFILE"] = ORIGINAL_USERPROFILE;
  if (ORIGINAL_SHARED_PROVIDERS === undefined) {
    delete Bun.env["BRIM_SERVICE_SHARED_PROVIDERS"];
  } else {
    Bun.env["BRIM_SERVICE_SHARED_PROVIDERS"] = ORIGINAL_SHARED_PROVIDERS;
  }
});

type CapturedCall = {
  readonly url: string;
  readonly init: RequestInit | undefined;
};

function requestUrl(input: Parameters<typeof fetch>[0]): string {
  if (typeof input === "string") return input;
  return input instanceof URL ? input.toString() : input.url;
}

function createMockFetch(
  handler: (
    url: string,
    init: RequestInit | undefined,
  ) => Response | Promise<Response>,
): {
  readonly fetchFn: typeof fetch;
  readonly calls: CapturedCall[];
} {
  const calls: CapturedCall[] = [];
  const fetchFn: typeof fetch = Object.assign(
    async (input: Parameters<typeof fetch>[0], init?: RequestInit) => {
      const url = requestUrl(input);
      calls.push({ url, init });
      return handler(url, init);
    },
    { preconnect: ORIGINAL_FETCH.preconnect },
  );
  return { fetchFn, calls };
}

function quotaFixture(
  overrides: Partial<GatewayQuotaSnapshot> = {},
): GatewayQuotaSnapshot {
  return {
    provider: "anthropic",
    account_key: "primary@example.com",
    source_cli: "claude",
    host: "macbook",
    plan_tier: "Max 20x",
    credits_balance: null,
    windows: [
      {
        window_id: "5h",
        window_label: "5-hour",
        window_kind: "rolling_5h",
        used_percent: 12,
        resets_at: "2026-12-16T09:00:00.000Z",
      },
      {
        window_id: "weekly",
        window_label: "Weekly",
        window_kind: "weekly",
        used_percent: 24,
        resets_at: "2026-12-20T00:00:00.000Z",
      },
    ],
    captured_at: "2026-12-16T06:00:00.000Z",
    ...overrides,
  };
}

describe("resolveLlmGatewayUrl", () => {
  it("returns trimmed URL when LLM_GATEWAY_URL is set", () => {
    expect(
      resolveLlmGatewayUrl({
        environment: {
          LLM_GATEWAY_URL: "  https://llm.tailnet-1a49.ts.net/  ",
        },
      }),
    ).toBe("https://llm.tailnet-1a49.ts.net/");
  });

  it("returns undefined when LLM_GATEWAY_URL is missing or whitespace", () => {
    expect(resolveLlmGatewayUrl({ environment: {} })).toBeUndefined();
    expect(
      resolveLlmGatewayUrl({ environment: { LLM_GATEWAY_URL: "   " } }),
    ).toBeUndefined();
  });
});

describe("resolveLlmGatewayToken", () => {
  it("prefers trimmed LLM_GATEWAY_ADMIN_TOKEN from the environment", async () => {
    const resolver = vi.fn(() =>
      Promise.resolve({ LLM_GATEWAY_ADMIN_TOKEN: "from-broker" }),
    );
    await expect(
      resolveLlmGatewayToken({
        environment: { LLM_GATEWAY_ADMIN_TOKEN: "  env-token  " },
        resolveCredentials: resolver,
      }),
    ).resolves.toBe("env-token");
    expect(resolver).not.toHaveBeenCalled();
  });

  it("falls back to resolveCredentialValues when env is absent", async () => {
    const resolver = vi.fn(() =>
      Promise.resolve({ LLM_GATEWAY_ADMIN_TOKEN: "broker-token" }),
    );
    await expect(
      resolveLlmGatewayToken({
        environment: {},
        resolveCredentials: resolver,
      }),
    ).resolves.toBe("broker-token");
    expect(resolver).toHaveBeenCalledWith(["LLM_GATEWAY_ADMIN_TOKEN"]);
  });

  it("returns undefined when credential lookup fails", async () => {
    const resolver = vi.fn(() =>
      Promise.reject(new Error("unknown credential")),
    );
    await expect(
      resolveLlmGatewayToken({
        environment: {},
        resolveCredentials: resolver,
      }),
    ).resolves.toBeUndefined();
  });
});

describe("provider mapping and Cocoa timestamp conversion", () => {
  it("maps source_cli and provider aliases to canonical Brim provider IDs", () => {
    expect(mapGatewayProvider("claude", "anthropic")).toBe("claude-code");
    expect(mapGatewayProvider(null, "anthropic")).toBe("claude-code");
    expect(mapGatewayProvider("codex", "openai")).toBe("codex");
    expect(mapGatewayProvider(null, "openai")).toBe("codex");
    expect(mapGatewayProvider("agy", "google")).toBe("antigravity");
    expect(mapGatewayProvider(null, "google")).toBe("antigravity");
    expect(mapGatewayProvider("grok", "xai")).toBe("grok");
    expect(mapGatewayProvider(null, "xai")).toBe("grok");
    expect(mapGatewayProvider("muse", "meta")).toBe("muse");
    expect(mapGatewayProvider(null, "meta")).toBe("muse");
    expect(mapGatewayProvider(null, "moonshot")).toBe("kimi");
  });

  it("converts ISO timestamps to Cocoa reference-date seconds", () => {
    const capturedIso = "2026-12-16T06:00:00.000Z";
    const resetIso = "2026-12-20T00:00:00.000Z";
    const expectedCapturedCocoa =
      Date.parse(capturedIso) / 1000 - COCOA_EPOCH_OFFSET_SECONDS;
    const expectedResetCocoa =
      Date.parse(resetIso) / 1000 - COCOA_EPOCH_OFFSET_SECONDS;

    expect(isoToCocoaSeconds(capturedIso)).toBe(expectedCapturedCocoa);
    expect(cocoaToMs(isoToCocoaSeconds(capturedIso))).toBe(
      Date.parse(capturedIso),
    );

    const [mapped] = mapGatewayQuotasToSnapshots([
      quotaFixture({
        captured_at: capturedIso,
        windows: [
          {
            window_id: "weekly",
            window_label: "Weekly",
            window_kind: "weekly",
            used_percent: 15,
            resets_at: resetIso,
          },
          {
            window_id: "credits",
            window_label: "Credits",
            window_kind: "credits",
            used_percent: null,
            resets_at: null,
          },
        ],
      }),
    ]);

    expect(mapped).toBeDefined();
    expect(mapped?.sourceTimestamp).toBe(expectedCapturedCocoa);
    expect(mapped?.windows[0]?.resetAt).toBe(expectedResetCocoa);
    expect(mapped?.windows[1]?.resetAt).toBeNull();
    expect(mapped?.windows[1]?.usedPercent).toBeNull();
  });

  it("sorts snapshots by provider priority ascending and attaches priority notes", () => {
    const quotas: GatewayQuotaSnapshot[] = [
      quotaFixture({
        provider: "xai",
        source_cli: "grok",
        plan_tier: "SuperGrok",
      }),
      quotaFixture({ provider: "anthropic", source_cli: "claude" }),
      quotaFixture({ provider: "meta", source_cli: "muse", plan_tier: null }),
      quotaFixture({
        provider: "openai",
        source_cli: "codex",
        plan_tier: "Pro",
      }),
      quotaFixture({ provider: "google", source_cli: "agy", plan_tier: null }),
    ];
    const priorities: GatewayProviderPriority[] = [
      {
        provider: "google",
        priority: 3,
        updated_at: "2026-12-16T05:00:00.000Z",
      },
      {
        provider: "openai",
        priority: 1,
        updated_at: "2026-12-16T05:00:00.000Z",
      },
      {
        provider: "anthropic",
        priority: 2,
        updated_at: "2026-12-16T05:00:00.000Z",
      },
      { provider: "xai", priority: 4, updated_at: "2026-12-16T05:00:00.000Z" },
    ];

    const snapshots = mapGatewayQuotasToSnapshots(quotas, priorities);
    for (const snapshot of snapshots) {
      expect(() => UsageSnapshotSchema.parse(snapshot)).not.toThrow();
    }

    expect(snapshots.map((snapshot) => snapshot.provider)).toEqual([
      "codex",
      "claude-code",
      "antigravity",
      "grok",
      "muse",
    ]);
    expect(snapshots[0]?.notes).toContain("priority:1");
    expect(snapshots[1]?.notes).toContain("priority:2");
    expect(snapshots[2]?.notes).toContain("priority:3");
    expect(snapshots[3]?.notes).toContain("priority:4");
    expect(snapshots[4]?.notes).not.toContain("priority:");
    expect(snapshots[0]?.priority).toBe(1);
    expect(snapshots[4]?.priority).toBeNull();
  });

  it("normalizes string and numeric credits_balance into notes", () => {
    const snapshots = mapGatewayQuotasToSnapshots([
      quotaFixture({
        provider: "openai",
        source_cli: "codex",
        credits_balance: "  $48.50  ",
      }),
      quotaFixture({
        provider: "xai",
        source_cli: "grok",
        credits_balance: 19.5,
      }),
      quotaFixture({
        provider: "anthropic",
        source_cli: "claude",
        credits_balance: "   ",
      }),
      quotaFixture({
        provider: "meta",
        source_cli: "muse",
        credits_balance: Number.NaN,
      }),
    ]);

    expect(snapshots[0]?.notes).toContain("credits:$48.50");
    expect(snapshots[1]?.notes).toContain("credits:19.5");
    expect(
      snapshots[2]?.notes?.some((note) => note.startsWith("credits:")),
    ).toBe(false);
    expect(
      snapshots[3]?.notes?.some((note) => note.startsWith("credits:")),
    ).toBe(false);
  });
});

describe("gateway priority ranking", () => {
  it("ranks snapshots by explicit gateway priority before budgetUsed while still enforcing the 5-hour gate", () => {
    const nowMs = Date.parse("2026-12-16T06:05:00.000Z");
    const quotas: GatewayQuotaSnapshot[] = [
      quotaFixture({
        provider: "anthropic",
        source_cli: "claude",
        windows: [
          {
            window_id: "5h",
            window_label: "5-hour",
            window_kind: "rolling_5h",
            used_percent: 20,
            resets_at: "2026-12-16T09:00:00.000Z",
          },
          {
            window_id: "weekly",
            window_label: "Weekly",
            window_kind: "weekly",
            used_percent: 80,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
      quotaFixture({
        provider: "openai",
        source_cli: "codex",
        windows: [
          {
            window_id: "weekly",
            window_label: "Weekly",
            window_kind: "weekly",
            used_percent: 10,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
      quotaFixture({
        provider: "xai",
        source_cli: "grok",
        windows: [
          {
            window_id: "5h",
            window_label: "5-hour",
            window_kind: "rolling_5h",
            used_percent: 96,
            resets_at: "2026-12-16T08:00:00.000Z",
          },
          {
            window_id: "weekly",
            window_label: "Weekly",
            window_kind: "weekly",
            used_percent: 5,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
    ];
    const priorities: GatewayProviderPriority[] = [
      { provider: "xai", priority: 0, updated_at: "2026-12-16T05:00:00.000Z" },
      {
        provider: "anthropic",
        priority: 1,
        updated_at: "2026-12-16T05:00:00.000Z",
      },
      {
        provider: "openai",
        priority: 2,
        updated_at: "2026-12-16T05:00:00.000Z",
      },
    ];

    const snapshots = mapGatewayQuotasToSnapshots(quotas, priorities);
    const result = rankSnapshots(snapshots, { nowMs });

    expect(result.ranked.map((entry) => entry.provider)).toEqual([
      "claude-code",
      "codex",
    ]);
    expect(result.ranked[0]?.priority).toBe(1);
    expect(result.ranked[1]?.priority).toBe(2);
    expect(result.unavailable.map((entry) => entry.provider)).toEqual(["grok"]);
    expect(result.unavailable[0]?.reason).toContain("5-hour exhausted");
  });
});

describe("loadGatewayRankingSnapshots", () => {
  it("fetches quotas and priorities with Bearer auth and caches snapshots", async () => {
    const cachePath = path.join(tempDir, "success-cache.json");
    const quotasPayload = {
      snapshots: [
        quotaFixture({
          provider: "anthropic",
          source_cli: "claude",
          windows: [
            {
              window_id: "5h",
              window_label: "5-hour",
              window_kind: "rolling_5h",
              used_percent: 20,
              resets_at: "2026-12-16T09:00:00.000Z",
            },
            {
              window_id: "weekly",
              window_label: "Weekly",
              window_kind: "weekly",
              used_percent: 45,
              resets_at: "2026-12-20T00:00:00.000Z",
            },
          ],
        }),
        quotaFixture({
          provider: "openai",
          source_cli: "codex",
          account_key: null,
          plan_tier: "Pro",
          windows: [
            {
              window_id: "weekly",
              window_label: "Weekly",
              window_kind: "weekly",
              used_percent: 12,
              resets_at: "2026-12-21T00:00:00.000Z",
            },
          ],
        }),
      ],
    };
    const prioritiesPayload = {
      priorities: [
        {
          provider: "openai",
          priority: 1,
          updated_at: "2026-12-16T05:00:00.000Z",
        },
        {
          provider: "anthropic",
          priority: 2,
          updated_at: "2026-12-16T05:00:00.000Z",
        },
      ],
    };

    const { fetchFn, calls } = createMockFetch((url) => {
      if (url.endsWith("/admin/v1/quotas")) {
        return Response.json(quotasPayload);
      }
      if (url.endsWith("/admin/v1/priorities")) {
        return Response.json(prioritiesPayload);
      }
      return new Response("Not Found", { status: 404 });
    });

    const snapshots = await loadGatewayRankingSnapshots({
      url: "https://llm-gateway.example.ts.net",
      token: "admin-secret",
      cachePath,
      fetch: fetchFn,
    });

    expect(calls).toHaveLength(2);
    for (const call of calls) {
      const headers = new Headers(call.init?.headers);
      expect(headers.get("authorization")).toBe("Bearer admin-secret");
      expect(call.init?.redirect).toBe("error");
      expect(call.init?.signal).toBeDefined();
    }
    expect(snapshots.map((snapshot) => snapshot.provider)).toEqual([
      "codex",
      "claude-code",
    ]);

    const nowMs = Date.parse("2026-12-16T06:05:00.000Z");
    const ranked = withKnownProviders(rankSnapshots(snapshots, { nowMs }));
    expect(ranked.ranked.map((entry) => entry.provider)).toEqual([
      "codex",
      "claude-code",
    ]);
    expect(ranked.ranked[0]?.budgetUsed).toBe(12);
    expect(ranked.ranked[0]?.planName).toBe("Pro");
    expect(ranked.ranked[1]?.fiveHourUsed).toBe(20);
    expect(ranked.ranked[1]?.accountLabel).toBe("primary@example.com");
  });

  it("integrates multi-pool Antigravity windows and 5-hour gating with rankSnapshots", () => {
    const snapshots = mapGatewayQuotasToSnapshots([
      quotaFixture({
        provider: "google",
        source_cli: "agy",
        account_key: null,
        plan_tier: null,
        windows: [
          {
            window_id: "gemini-5h",
            window_label: "Gemini 5-hour",
            window_kind: "model_scoped:Gemini",
            used_percent: 30,
            resets_at: "2026-12-16T08:00:00.000Z",
          },
          {
            window_id: "gemini-weekly",
            window_label: "Gemini weekly",
            window_kind: "model_scoped:Gemini",
            used_percent: 18,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
          {
            window_id: "claude-5h",
            window_label: "Claude/GPT 5-hour",
            window_kind: "model_scoped:Claude/GPT",
            used_percent: 100,
            resets_at: "2026-12-16T08:00:00.000Z",
          },
          {
            window_id: "claude-weekly",
            window_label: "Claude/GPT weekly",
            window_kind: "model_scoped:Claude/GPT",
            used_percent: 5,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
      quotaFixture({
        provider: "xai",
        source_cli: "grok",
        windows: [
          {
            window_id: "5h",
            window_label: "5-hour",
            window_kind: "rolling_5h",
            used_percent: 95,
            resets_at: "2026-12-16T08:00:00.000Z",
          },
          {
            window_id: "weekly",
            window_label: "Weekly",
            window_kind: "weekly",
            used_percent: 10,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
      quotaFixture({
        provider: "meta",
        source_cli: "muse",
        windows: [
          {
            window_id: "weekly",
            window_label: "Weekly",
            window_kind: "weekly",
            used_percent: 42,
            resets_at: "2026-12-20T00:00:00.000Z",
          },
        ],
      }),
    ]);

    const nowMs = Date.parse("2026-12-16T06:05:00.000Z");
    const result = rankSnapshots(snapshots, { nowMs });

    expect(result.ranked.map((entry) => entry.provider)).toEqual([
      "antigravity",
      "muse",
    ]);
    expect(result.ranked[0]?.budgetUsed).toBe(18);
    expect(result.ranked[0]?.pools).toHaveLength(2);
    expect(result.unavailable.map((entry) => entry.provider)).toEqual(["grok"]);
    expect(result.unavailable[0]?.reason).toContain("5-hour exhausted");
  });
});

describe("loadGatewayRankingSnapshots errors and delegation", () => {
  it("throws a non-unavailable Error on 401 even if a stale cache exists", async () => {
    const cachePath = path.join(tempDir, "auth-cache.json");
    await writeFile(
      cachePath,
      JSON.stringify(mapGatewayQuotasToSnapshots([quotaFixture()])),
    );
    const { fetchFn } = createMockFetch(
      () => new Response("Unauthorized", { status: 401 }),
    );

    const promise = loadGatewayRankingSnapshots({
      url: "https://llm-gateway.example.ts.net",
      token: "bad-token",
      cachePath,
      fetch: fetchFn,
    });
    await expect(promise).rejects.toThrow("401");
    await expect(promise).rejects.not.toBeInstanceOf(
      BrimServiceUnavailableError,
    );
  });

  it("throws BrimServiceUnavailableError on 503 when no cache exists", async () => {
    const cachePath = path.join(tempDir, "missing-503-cache.json");
    const { fetchFn } = createMockFetch(
      () => new Response("Service Unavailable", { status: 503 }),
    );

    const promise = loadGatewayRankingSnapshots({
      url: "https://llm-gateway.example.ts.net",
      token: "admin-secret",
      cachePath,
      fetch: fetchFn,
    });
    await expect(promise).rejects.toBeInstanceOf(BrimServiceUnavailableError);
    await expect(promise).rejects.toThrow("503");
  });

  it("falls back to stale cached snapshots on 503 or network error", async () => {
    const cachePath = path.join(tempDir, "fallback-cache.json");
    const cachedSnapshots = mapGatewayQuotasToSnapshots([
      quotaFixture({ provider: "openai", source_cli: "codex" }),
    ]);
    await writeFile(cachePath, JSON.stringify(cachedSnapshots));

    const { fetchFn: fetch503 } = createMockFetch(
      () => new Response("Service Unavailable", { status: 503 }),
    );

    const stale503 = await loadGatewayRankingSnapshots({
      url: "https://llm-gateway.example.ts.net",
      token: "admin-secret",
      cachePath,
      fetch: fetch503,
    });
    expect(stale503).toHaveLength(1);
    expect(stale503[0]?.provider).toBe("codex");
    expect(stale503[0]?.freshness).toEqual({
      stale: { reason: "llm-gateway service returned 503" },
    });

    const { fetchFn: fetchNetworkErr } = createMockFetch(() =>
      Promise.reject(new TypeError("fetch failed")),
    );

    const staleNetwork = await loadGatewayRankingSnapshots({
      url: "https://llm-gateway.example.ts.net",
      token: "admin-secret",
      cachePath,
      fetch: fetchNetworkErr,
    });
    expect(staleNetwork).toHaveLength(1);
    expect(staleNetwork[0]?.provider).toBe("codex");
    expect(staleNetwork[0]?.freshness).toEqual({
      stale: { reason: "llm-gateway service could not be reached" },
    });
  });

  it("delegates from loadBrimRankingSnapshots when LLM_GATEWAY_URL is configured and applies shared-provider filter when non-empty", async () => {
    Bun.env["HOME"] = tempDir;
    Bun.env["USERPROFILE"] = tempDir;

    const localFile = path.join(tempDir, "local-snapshots.json");
    await writeFile(
      localFile,
      JSON.stringify(
        mapGatewayQuotasToSnapshots([
          quotaFixture({ provider: "meta", source_cli: "muse" }),
        ]),
      ),
    );

    const { fetchFn } = createMockFetch((url) => {
      if (url.endsWith("/admin/v1/quotas")) {
        return Response.json([
          quotaFixture({ provider: "openai", source_cli: "codex" }),
          quotaFixture({ provider: "anthropic", source_cli: "claude" }),
        ]);
      }
      return new Response("Not Found", { status: 404 });
    });
    globalThis.fetch = fetchFn;
    Bun.env["LLM_GATEWAY_URL"] = "https://llm-gateway.example.ts.net";
    Bun.env["LLM_GATEWAY_ADMIN_TOKEN"] = "admin-secret";
    delete Bun.env["BRIM_SERVICE_SHARED_PROVIDERS"];

    const remote = await loadBrimRankingSnapshots(localFile, false);
    expect(remote.map((snapshot) => snapshot.provider)).toEqual([
      "codex",
      "claude-code",
    ]);
    expect(
      remote.every((snapshot) => "current" in (snapshot.freshness ?? {})),
    ).toBe(true);

    Bun.env["BRIM_SERVICE_SHARED_PROVIDERS"] = "codex";
    const filtered = await loadBrimRankingSnapshots(localFile, false);
    expect(filtered[0]?.freshness).toEqual({ current: {} });
    expect(filtered[1]?.freshness).toEqual({
      stale: { reason: "subscription account is not verified on this device" },
    });

    const explicitLocal = await loadBrimRankingSnapshots(localFile, true);
    expect(explicitLocal.map((snapshot) => snapshot.provider)).toEqual([
      "muse",
    ]);
  });
});
