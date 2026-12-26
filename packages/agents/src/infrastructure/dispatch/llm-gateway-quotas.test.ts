import { describe, expect, it, vi } from "vitest";
import { DISPATCH_PROVIDERS } from "@shepherdjerred/agent-identity/dispatch-contract";
import { createLlmGatewayQuotaSource } from "#infrastructure/dispatch/llm-gateway-quotas.ts";
import { createTrackerForumLeasesSource } from "#infrastructure/dispatch/tracker-forum-leases.ts";

function quotasFor(rows: readonly unknown[]) {
  return createLlmGatewayQuotaSource({
    adminUrl: "https://gw.internal",
    fetch: () => Promise.resolve(Response.json(rows)),
  }).listQuotas();
}

async function antigravityFor(windows: readonly unknown[]) {
  const quotas = await quotasFor([{ provider: "google", windows }]);
  return quotas.find((quota) => quota.provider === "antigravity");
}

describe("createLlmGatewayQuotaSource", () => {
  it("returns default healthy snapshots when unconfigured", async () => {
    const source = createLlmGatewayQuotaSource();
    const quotas = await source.listQuotas();
    expect(quotas.map((q) => q.provider)).toEqual([...DISPATCH_PROVIDERS]);
    expect(quotas.every((q) => q.remainingPct === 100 && !q.exhausted)).toBe(
      true,
    );
  });

  it("maps upstream providers from /admin/v1/quotas and sends bearer auth", async () => {
    const fetchMock = vi.fn(
      (input: string | URL | Request, init?: RequestInit) => {
        const url =
          typeof input === "string"
            ? input
            : input instanceof URL
              ? input.href
              : input.url;
        expect(url).toBe("https://gw.internal/admin/v1/quotas");
        const headers = new Headers(init?.headers);
        expect(headers.get("authorization")).toBe("Bearer secret-admin-token");
        return Promise.resolve(
          Response.json([
            {
              provider: "anthropic",
              captured_at: "2026-12-22T11:55:00Z",
              windows: [
                {
                  window_id: "5h",
                  window_label: "5-hour session",
                  used_percent: 30,
                  resets_at: "2026-12-22T14:00:00Z",
                },
                {
                  window_id: "7d_all",
                  window_label: "7-day all models",
                  used_percent: 25,
                  resets_at: "2026-12-28T00:00:00Z",
                },
              ],
            },
            {
              provider: "openai",
              captured_at: "2026-12-22T11:58:00Z",
              windows: [
                {
                  window_id: "5h",
                  used_percent: 92,
                  resets_at: "2026-12-22T13:00:00Z",
                },
                {
                  window_id: "7d",
                  used_percent: 40,
                  resets_at: "2026-12-27T00:00:00Z",
                },
              ],
            },
            {
              provider: "google",
              captured_at: "2026-12-22T11:50:00Z",
              windows: [
                {
                  window_id: "antigravity-gemini-5h",
                  used_percent: 20,
                  resets_at: "2026-12-22T16:00:00Z",
                },
              ],
            },
            {
              provider: "xai",
              captured_at: "2026-12-22T11:59:00Z",
              windows: [
                {
                  window_id: "weekly",
                  used_percent: 100,
                  resets_at: "2026-12-25T00:00:00Z",
                },
              ],
            },
            {
              provider: "meta",
              captured_at: "2026-12-22T11:59:00Z",
              windows: [
                {
                  window_id: "weekly",
                  used_percent: 15,
                  resets_at: "2026-12-26T00:00:00Z",
                },
              ],
            },
            {
              provider: "groq",
              captured_at: "2026-12-22T11:59:00Z",
              windows: [{ window_id: "daily", used_percent: 10 }],
            },
          ]),
        );
      },
    );

    const source = createLlmGatewayQuotaSource({
      adminUrl: "https://gw.internal///",
      adminToken: "secret-admin-token",
      fetch: fetchMock,
    });
    const quotas = await source.listQuotas();
    expect(quotas).toHaveLength(5);

    const claude = quotas.find((q) => q.provider === "claude-code");
    expect(claude).toEqual({
      provider: "claude-code",
      remainingPct: 70,
      fiveHourUsedPct: 30,
      weeklyUsedPct: 25,
      resetsAt: "2026-12-22T14:00:00Z",
      exhausted: false,
    });

    const codex = quotas.find((q) => q.provider === "codex");
    expect(codex?.exhausted).toBe(true);
    expect(codex?.fiveHourUsedPct).toBe(92);

    const agy = quotas.find((q) => q.provider === "antigravity");
    expect(agy?.remainingPct).toBe(80);
    expect(agy?.exhausted).toBe(false);

    const grok = quotas.find((q) => q.provider === "grok");
    expect(grok?.exhausted).toBe(true);
    expect(grok?.weeklyUsedPct).toBe(100);

    const muse = quotas.find((q) => q.provider === "muse");
    expect(muse?.remainingPct).toBe(85);
    expect(muse?.exhausted).toBe(false);
  });

  it("keeps every provider available when the gateway reports none or some", async () => {
    const empty = await quotasFor([]);
    expect(empty.map((q) => q.provider)).toEqual([...DISPATCH_PROVIDERS]);

    const partial = await quotasFor([
      {
        provider: "openai",
        captured_at: "2026-12-22T11:58:00Z",
        windows: [{ window_id: "7d", used_percent: 40 }],
      },
    ]);
    expect(partial.map((q) => q.provider)).toEqual([...DISPATCH_PROVIDERS]);
    expect(partial.find((q) => q.provider === "codex")?.remainingPct).toBe(60);
    expect(partial.find((q) => q.provider === "muse")?.exhausted).toBe(false);
  });

  it("falls back to defaults on HTTP error or network failure", async () => {
    const httpErrSource = createLlmGatewayQuotaSource({
      adminUrl: "https://gw.internal",
      fetch: () => Promise.resolve(new Response("boom", { status: 503 })),
    });
    expect(await httpErrSource.listQuotas()).toHaveLength(5);
    expect(await httpErrSource.measureQuotas()).toBeNull();

    const netErrSource = createLlmGatewayQuotaSource({
      adminUrl: "https://gw.internal",
      fetch: () => Promise.reject(new Error("ECONNREFUSED")),
    });
    expect(await netErrSource.listQuotas()).toHaveLength(5);
    expect(await netErrSource.measureQuotas()).toBeNull();
  });

  it("measures only the providers the gateway has a reading for", async () => {
    const source = createLlmGatewayQuotaSource({
      adminUrl: "https://gw.internal",
      fetch: () =>
        Promise.resolve(
          Response.json([
            {
              provider: "openai",
              windows: [{ window_id: "7d", used_percent: 40 }],
            },
            { provider: "xai", windows: [] },
          ]),
        ),
    });
    const measured = await source.measureQuotas();
    expect(measured?.map((q) => [q.provider, q.remainingPct])).toEqual([
      ["codex", 60],
    ]);
  });
});

describe("LLM Gateway quota windows", () => {
  it("ignores the third-party pool when reading Antigravity quota", async () => {
    expect(
      await antigravityFor([
        {
          window_id: "antigravity-3p-5h",
          used_percent: 100,
          resets_at: "2026-12-26T00:00:00Z",
        },
        { window_id: "antigravity-3p-weekly", used_percent: 100 },
        {
          window_id: "antigravity-gemini-5h",
          used_percent: 10,
          resets_at: "2026-12-25T23:00:00Z",
        },
        { window_id: "antigravity-gemini-weekly", used_percent: 35 },
      ]),
    ).toEqual({
      provider: "antigravity",
      remainingPct: 65,
      fiveHourUsedPct: 10,
      weeklyUsedPct: 35,
      resetsAt: "2026-12-25T23:00:00Z",
      exhausted: false,
    });
  });

  it("marks Antigravity exhausted when its Gemini pool is", async () => {
    const quota = await antigravityFor([
      { window_id: "antigravity-gemini-5h", used_percent: 95 },
      { window_id: "antigravity-3p-5h", used_percent: 0 },
    ]);
    expect(quota?.exhausted).toBe(true);
  });

  it("treats Antigravity without Gemini windows as unknown, not exhausted", async () => {
    expect(
      await antigravityFor([
        { window_id: "antigravity-3p-5h", used_percent: 100 },
      ]),
    ).toEqual({
      provider: "antigravity",
      remainingPct: 100,
      fiveHourUsedPct: null,
      weeklyUsedPct: null,
      resetsAt: null,
      exhausted: false,
    });
  });

  it("reads Muse's 300m window as its five-hour window", async () => {
    const quotas = await quotasFor([
      {
        provider: "meta",
        windows: [
          { window_id: "300m", used_percent: 92 },
          { window_id: "weekly", used_percent: 15 },
        ],
      },
    ]);
    expect(quotas.find((quota) => quota.provider === "muse")).toMatchObject({
      fiveHourUsedPct: 92,
      weeklyUsedPct: 15,
      exhausted: true,
    });
  });
});

describe("createTrackerForumLeasesSource", () => {
  it("returns empty list when unconfigured or unreachable", async () => {
    expect(await createTrackerForumLeasesSource().listLeases()).toEqual([]);
    const broken = createTrackerForumLeasesSource({
      trackerApiUrl: "https://tracker.internal",
      fetch: () => Promise.reject(new Error("offline")),
    });
    expect(await broken.listLeases()).toEqual([]);
  });

  it("extracts machine+lock pairs from active open notice posts", async () => {
    const source = createTrackerForumLeasesSource({
      trackerApiUrl: "https://tracker.internal",
      workerIds: ["karpathy", "macbook"],
      fetch: () =>
        Promise.resolve(
          Response.json({
            result: {
              data: {
                items: [
                  {
                    identifier: "FM-10",
                    kind: "notice",
                    state: "open",
                    expired: false,
                    title: "Holding test-postgres on karpathy",
                    body: "Running extended DB suite with docker too.",
                    scopes: ["host:karpathy"],
                  },
                  {
                    identifier: "FM-11",
                    kind: "notice",
                    state: "open",
                    expired: true,
                    title: "Expired docker lease on macbook",
                    body: "",
                    scopes: [],
                  },
                  {
                    identifier: "FM-12",
                    kind: "discussion",
                    state: "open",
                    title: "Talking about mc-harness on karpathy",
                    body: "",
                    scopes: [],
                  },
                ],
              },
            },
          }),
        ),
    });

    const leases = await source.listLeases();
    expect(leases).toEqual([
      {
        machineId: "karpathy",
        lock: "test-postgres",
        noticeIdentifier: "FM-10",
        title: "Holding test-postgres on karpathy",
      },
      {
        machineId: "karpathy",
        lock: "docker",
        noticeIdentifier: "FM-10",
        title: "Holding test-postgres on karpathy",
      },
    ]);
  });
});
