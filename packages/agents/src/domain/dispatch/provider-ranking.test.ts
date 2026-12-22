import { describe, expect, it } from "vitest";
import type {
  DispatchProvider,
  ProviderQuotaSnapshot,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import {
  classifyTaskTier,
  computeResetUrgencyMultiplier,
  isProviderExhausted,
  rankProviders,
} from "#domain/dispatch/provider-ranking.ts";

const NOW = new Date("2026-12-22T12:00:00.000Z");

function makeQuota(
  provider: DispatchProvider,
  overrides: Partial<ProviderQuotaSnapshot> = {},
): ProviderQuotaSnapshot {
  return {
    provider,
    remainingPct: 80,
    fiveHourUsedPct: 20,
    weeklyUsedPct: 20,
    resetsAt: null,
    exhausted: false,
    ...overrides,
  };
}

function allEqualQuotas(remainingPct = 80): ProviderQuotaSnapshot[] {
  return [
    makeQuota("claude-code", { remainingPct }),
    makeQuota("codex", { remainingPct }),
    makeQuota("antigravity", { remainingPct }),
    makeQuota("grok", { remainingPct }),
    makeQuota("muse", { remainingPct }),
  ];
}

describe("classifyTaskTier", () => {
  it("classifies l and xl efforts as complex_design", () => {
    expect(classifyTaskTier({ effort: "l" })).toBe("complex_design");
    expect(classifyTaskTier({ effort: "xl" })).toBe("complex_design");
  });

  it("classifies design, UI, UX, architecture, mockup, RFC, and major refactor as complex_design", () => {
    expect(classifyTaskTier({ title: "Redesign dashboard UI layout" })).toBe(
      "complex_design",
    );
    expect(classifyTaskTier({ labels: ["ux", "frontend"] })).toBe(
      "complex_design",
    );
    expect(classifyTaskTier({ kind: "rfc" })).toBe("complex_design");
    expect(
      classifyTaskTier({
        description: "Propose new architecture for queue dispatcher",
      }),
    ).toBe("complex_design");
    expect(classifyTaskTier({ title: "Major refactor of storage layer" })).toBe(
      "complex_design",
    );
    expect(classifyTaskTier({ title: "Create mockup for settings" })).toBe(
      "complex_design",
    );
  });

  it("classifies xs effort and docs/chore/typo/copy/bump/config tweak as straightforward", () => {
    expect(classifyTaskTier({ effort: "xs" })).toBe("straightforward");
    expect(classifyTaskTier({ kind: "docs", title: "Update README" })).toBe(
      "straightforward",
    );
    expect(classifyTaskTier({ title: "Fix typo in error message" })).toBe(
      "straightforward",
    );
    expect(classifyTaskTier({ labels: ["chore"] })).toBe("straightforward");
    expect(classifyTaskTier({ title: "Bump dependency version" })).toBe(
      "straightforward",
    );
    expect(classifyTaskTier({ title: "Small config tweak for timeout" })).toBe(
      "straightforward",
    );
  });

  it("classifies s, m, and unset signals as standard", () => {
    expect(classifyTaskTier({ effort: "s", title: "Add retry loop" })).toBe(
      "standard",
    );
    expect(classifyTaskTier({ effort: "m", title: "Fix worker probe" })).toBe(
      "standard",
    );
    expect(classifyTaskTier({})).toBe("standard");
  });
});

describe("computeResetUrgencyMultiplier", () => {
  it("stays bounded in [0.85, 1.50] across extreme inputs", () => {
    const cases: readonly [number, string | null][] = [
      [100, new Date(NOW.getTime() + 60_000).toISOString()],
      [100, new Date(NOW.getTime() + 30 * 60_000).toISOString()],
      [50, new Date(NOW.getTime() + 6 * 3_600_000).toISOString()],
      [5, new Date(NOW.getTime() + 120 * 3_600_000).toISOString()],
      [0, new Date(NOW.getTime() + 120 * 3_600_000).toISOString()],
      [80, null],
      [80, "not-a-date"],
      [80, new Date(NOW.getTime() - 10_000).toISOString()],
    ];
    for (const [remainingPct, resetsAt] of cases) {
      const multiplier = computeResetUrgencyMultiplier(
        remainingPct,
        resetsAt,
        NOW,
      );
      expect(multiplier).toBeGreaterThanOrEqual(0.85);
      expect(multiplier).toBeLessThanOrEqual(1.5);
    }
  });

  it("boosts providers with plentiful remaining capacity and imminent reset", () => {
    const soon = new Date(NOW.getTime() + 30 * 60_000).toISOString();
    const withinDay = new Date(NOW.getTime() + 10 * 3_600_000).toISOString();
    const far = new Date(NOW.getTime() + 100 * 3_600_000).toISOString();

    const soonBoost = computeResetUrgencyMultiplier(90, soon, NOW);
    const dayBoost = computeResetUrgencyMultiplier(90, withinDay, NOW);
    const farNormal = computeResetUrgencyMultiplier(90, far, NOW);

    expect(soonBoost).toBeGreaterThan(dayBoost);
    expect(dayBoost).toBeGreaterThan(farNormal);
    expect(farNormal).toBe(1);
  });

  it("dampens scarce quota when reset is far away", () => {
    const far = new Date(NOW.getTime() + 120 * 3_600_000).toISOString();
    const scarce = computeResetUrgencyMultiplier(10, far, NOW);
    expect(scarce).toBeLessThan(1);
    expect(scarce).toBeGreaterThanOrEqual(0.85);
  });
});

describe("rankProviders", () => {
  it("excludes exhausted providers by flag, 5h >= 90%, or weekly >= 100%", () => {
    expect(
      isProviderExhausted(makeQuota("claude-code", { exhausted: true })),
    ).toBe(true);
    expect(
      isProviderExhausted(makeQuota("codex", { fiveHourUsedPct: 90 })),
    ).toBe(true);
    expect(isProviderExhausted(makeQuota("grok", { weeklyUsedPct: 100 }))).toBe(
      true,
    );
    expect(
      isProviderExhausted(
        makeQuota("antigravity", { fiveHourUsedPct: 89, weeklyUsedPct: 99 }),
      ),
    ).toBe(false);

    const quotas = [
      makeQuota("claude-code", { exhausted: true }),
      makeQuota("codex", { fiveHourUsedPct: 92 }),
      makeQuota("antigravity", { weeklyUsedPct: 100 }),
      makeQuota("grok", { remainingPct: 60 }),
      makeQuota("muse", { remainingPct: 40 }),
    ];
    const result = rankProviders(quotas, { effort: "l" }, "auto", NOW);
    expect(result.ranked.map((entry) => entry.provider)).toEqual([
      "grok",
      "muse",
    ]);
    expect(result.selected).toBe("grok");
  });

  it("applies tier weights for complex_design, standard, and straightforward", () => {
    const quotas = allEqualQuotas(80);
    expect(rankProviders(quotas, { effort: "xl" }, "auto", NOW).selected).toBe(
      "claude-code",
    );
    expect(rankProviders(quotas, { effort: "m" }, "auto", NOW).selected).toBe(
      "codex",
    );
    expect(rankProviders(quotas, { effort: "xs" }, "auto", NOW).selected).toBe(
      "grok",
    );
  });

  it("lets reset urgency promote an about-to-reset provider with unused quota", () => {
    const soon = new Date(NOW.getTime() + 20 * 60_000).toISOString();
    const quotas = [
      makeQuota("codex", { remainingPct: 75, resetsAt: null }),
      makeQuota("antigravity", { remainingPct: 80, resetsAt: soon }),
    ];
    // standard weights: codex 1.35 * 75 = 101.25; antigravity 1.15 * 80 * ~1.37 = ~126
    const result = rankProviders(quotas, { effort: "m" }, "auto", NOW);
    expect(result.selected).toBe("antigravity");
  });

  it("honors explicit provider choice or returns null with reason when exhausted", () => {
    const quotas = [
      makeQuota("claude-code", { remainingPct: 90 }),
      makeQuota("muse", { remainingPct: 50, fiveHourUsedPct: 95 }),
    ];

    const direct = rankProviders(quotas, { effort: "xs" }, "claude-code", NOW);
    expect(direct.selected).toBe("claude-code");
    expect(direct.reason).toBe("explicit_provider_choice");

    const blocked = rankProviders(quotas, { effort: "xs" }, "muse", NOW);
    expect(blocked.selected).toBeNull();
    expect(blocked.reason).toBe("requested_provider_exhausted:muse");
  });

  it("returns null when all providers are exhausted", () => {
    const quotas = [
      makeQuota("claude-code", { exhausted: true }),
      makeQuota("codex", { fiveHourUsedPct: 91 }),
    ];
    const result = rankProviders(quotas, {}, "auto", NOW);
    expect(result.selected).toBeNull();
    expect(result.reason).toBe("all_providers_exhausted");
  });
});
