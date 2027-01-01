import type { BudgetLikeItem } from "@shepherdjerred/iris-protocol/provider-limits";
import { describe, expect, test } from "vitest";
import {
  evaluateProviderLimits,
  formatBlockedProviderMessage,
  resolveModelProvider,
} from "#src/brain/billing/provider-limits.ts";

function makeBudget(overrides: Partial<BudgetLikeItem>): BudgetLikeItem {
  return {
    id: "b-1",
    scope: "shared",
    provider: null,
    period: "daily",
    softLimitUsd: 20,
    hardLimitUsd: 40,
    spentUsd: 0,
    remainingUsd: 40,
    utilizationRatio: 0,
    resetsAt: "2027-01-01T00:00:00Z",
    softExceeded: false,
    ...overrides,
  };
}

describe("evaluateProviderLimits", () => {
  test("blocks exhausted provider while leaving healthy providers available and flagging warnings", () => {
    const limits = evaluateProviderLimits({
      budgets: [
        makeBudget({
          id: "shared-daily",
          provider: null,
          softLimitUsd: 35,
          hardLimitUsd: 70,
          spentUsd: 65.27,
          remainingUsd: 3.78,
          utilizationRatio: 0.946,
          softExceeded: true,
        }),
        makeBudget({
          id: "anth-daily",
          provider: "anthropic",
          hardLimitUsd: 40,
          spentUsd: 40.02,
          remainingUsd: 0,
          utilizationRatio: 1.024,
          softExceeded: true,
        }),
        makeBudget({
          id: "openai-daily",
          provider: "openai",
          softLimitUsd: 20,
          hardLimitUsd: 40,
          spentUsd: 25.25,
          remainingUsd: 14.74,
          utilizationRatio: 0.631,
          softExceeded: true,
        }),
        makeBudget({
          id: "google-daily",
          provider: "google",
          softLimitUsd: 10,
          hardLimitUsd: 20,
          spentUsd: 0,
          remainingUsd: 20,
          utilizationRatio: 0,
          softExceeded: false,
        }),
      ],
    });

    expect(limits.global.status).toBe("warning");
    expect(limits.global.severity).toBe("critical");
    expect(limits.global.reason).toContain("Shared daily budget at 95%");

    expect(limits.byProvider.anthropic.status).toBe("blocked");
    expect(limits.byProvider.anthropic.severity).toBe("blocked");
    expect(limits.byProvider.anthropic.reason).toContain(
      "Anthropic daily cap reached",
    );

    expect(limits.byProvider.openai.status).toBe("warning");
    expect(limits.byProvider.openai.severity).toBe("warn");

    expect(limits.byProvider.google.status).toBe("ok");
    expect(limits.byProvider.google.severity).toBe("none");

    const blockedMsg = formatBlockedProviderMessage(
      limits.byProvider.anthropic,
      limits,
    );
    expect(blockedMsg).toContain("OpenAI or Google");
  });

  test("blocks all providers when global shared budget is exhausted", () => {
    const limits = evaluateProviderLimits({
      budgets: [
        makeBudget({
          id: "shared-daily",
          provider: null,
          hardLimitUsd: 70,
          spentUsd: 70,
          remainingUsd: 0,
          utilizationRatio: 1,
          softExceeded: true,
        }),
        makeBudget({
          id: "google-daily",
          provider: "google",
          hardLimitUsd: 20,
          spentUsd: 0,
          remainingUsd: 20,
          utilizationRatio: 0,
        }),
      ],
    });

    expect(limits.global.status).toBe("blocked");
    expect(limits.byProvider.anthropic.status).toBe("blocked");
    expect(limits.byProvider.openai.status).toBe("blocked");
    expect(limits.byProvider.google.status).toBe("blocked");
    expect(
      formatBlockedProviderMessage(limits.byProvider.google, limits),
    ).toContain("Shared daily cap reached");
  });

  test("respects keyEnabled=false and allowedProviders allowlist", () => {
    const disabled = evaluateProviderLimits({
      budgets: [],
      keyEnabled: false,
    });
    expect(disabled.global.status).toBe("blocked");
    expect(disabled.byProvider.openai.status).toBe("blocked");

    const restricted = evaluateProviderLimits({
      budgets: [],
      keyEnabled: true,
      allowedProviders: ["openai", "google"],
    });
    expect(restricted.byProvider.anthropic.status).toBe("blocked");
    expect(restricted.byProvider.anthropic.scope).toBe("key_policy");
    expect(restricted.byProvider.openai.status).toBe("ok");
    expect(restricted.byProvider.google.status).toBe("ok");
  });

  test("resolves providers for catalog and unknown model IDs", () => {
    expect(resolveModelProvider("claude-sonnet-5-6")).toBe("anthropic");
    expect(resolveModelProvider("gpt-6.2-sol")).toBe("openai");
    expect(resolveModelProvider("gemini-4-carbon")).toBe("google");
    expect(resolveModelProvider("claude-future-9")).toBe("anthropic");
    expect(resolveModelProvider("unknown-custom-model")).toBeNull();
  });
});
