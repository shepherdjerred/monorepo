import { describe, expect, it } from "vitest";
import {
  DISPATCH_PROVIDERS,
  type DispatchProvider,
  type ProviderQuotaSnapshot,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import { recommendProvider } from "#domain/dispatch/recommend-provider.ts";

const NOW = new Date("2026-12-26T00:00:00.000Z");
const ALL = { candidates: [...DISPATCH_PROVIDERS] };

function quota(
  provider: DispatchProvider,
  remainingPct: number,
): ProviderQuotaSnapshot {
  return {
    provider,
    remainingPct,
    fiveHourUsedPct: null,
    weeklyUsedPct: 100 - remainingPct,
    resetsAt: null,
    exhausted: remainingPct <= 0,
  };
}

// Live readings on 2026-12-26.
const LIVE = [
  quota("claude-code", 4),
  quota("codex", 0),
  quota("antigravity", 0),
  quota("grok", 100),
  quota("muse", 1),
];

describe("recommendProvider", () => {
  it("picks by remaining usage and skips exhausted providers", () => {
    expect(recommendProvider(LIVE, ALL, NOW)).toEqual({
      provider: "grok",
      reason: "highest_ranked_provider",
      remainingPct: 100,
    });
  });

  it("only considers providers the caller can launch", () => {
    expect(
      recommendProvider(
        LIVE,
        { candidates: ["claude-code", "codex", "muse"] },
        NOW,
      ).provider,
    ).toBe("claude-code");
  });

  it("says when every measured candidate is out of quota", () => {
    expect(
      recommendProvider(LIVE, { candidates: ["codex", "antigravity"] }, NOW),
    ).toEqual({
      provider: null,
      reason: "all_providers_exhausted",
      remainingPct: null,
    });
  });

  it.each([
    { name: "usage could not be read", measured: null },
    { name: "no candidate has a reading", measured: [quota("codex", 80)] },
  ])("does not guess when $name", ({ measured }) => {
    expect(
      recommendProvider(measured, { candidates: ["grok"] }, NOW),
    ).toMatchObject({ provider: null, reason: "usage_unavailable" });
  });
});
