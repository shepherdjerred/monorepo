import type {
  IrisProviderLimits,
  ProviderLimitSnapshot,
} from "@shepherdjerred/iris-protocol/provider-limits";
import type { ModelOption } from "@shepherdjerred/iris-protocol/sessions";
import { describe, expect, test } from "vitest";
import {
  deriveComposerBudgetNotice,
  deriveTopBarBudgetAlert,
  formatProviderGroupStatus,
  pickAvailableModel,
} from "#src/features/shell/provider-limits.ts";

const MODELS: readonly ModelOption[] = [
  {
    id: "claude-sonnet-5-6",
    provider: "anthropic",
    displayName: "Claude Sonnet 5.6",
    description: "",
    tier: "deep",
    contextWindow: 200_000,
    inputUsdPerMillion: 3,
    outputUsdPerMillion: 15,
    supportsWebSearch: true,
    supportsReasoningSummaries: true,
  },
  {
    id: "gpt-6.2-sol",
    provider: "openai",
    displayName: "GPT-6.2 Sol",
    description: "",
    tier: "deep",
    contextWindow: 200_000,
    inputUsdPerMillion: 2,
    outputUsdPerMillion: 10,
    supportsWebSearch: true,
    supportsReasoningSummaries: true,
  },
  {
    id: "gemini-4-carbon",
    provider: "google",
    displayName: "Gemini 4 Carbon",
    description: "",
    tier: "deep",
    contextWindow: 200_000,
    inputUsdPerMillion: 1.5,
    outputUsdPerMillion: 8,
    supportsWebSearch: true,
    supportsReasoningSummaries: true,
  },
];

function okSnap(
  provider: ProviderLimitSnapshot["provider"],
): ProviderLimitSnapshot {
  return {
    provider,
    status: "ok",
    severity: "none",
    scope: null,
    period: null,
    spentUsd: null,
    hardLimitUsd: null,
    softLimitUsd: null,
    remainingUsd: null,
    utilizationRatio: null,
    resetsAt: null,
    reason: null,
  };
}

const LIVE_LIKE_LIMITS: IrisProviderLimits = {
  global: {
    provider: null,
    status: "warning",
    severity: "critical",
    scope: "shared",
    period: "daily",
    spentUsd: 65.27,
    hardLimitUsd: 70,
    softLimitUsd: 35,
    remainingUsd: 3.78,
    utilizationRatio: 0.946,
    resetsAt: "2027-01-01T00:00:00Z",
    reason: "Shared daily budget at 95% ($3.78 left of $70.00)",
  },
  byProvider: {
    anthropic: {
      provider: "anthropic",
      status: "blocked",
      severity: "blocked",
      scope: "shared",
      period: "daily",
      spentUsd: 40.02,
      hardLimitUsd: 40,
      softLimitUsd: 20,
      remainingUsd: 0,
      utilizationRatio: 1.024,
      resetsAt: "2027-01-01T00:00:00Z",
      reason: "Anthropic daily cap reached ($40.02 / $40.00)",
    },
    openai: {
      provider: "openai",
      status: "warning",
      severity: "warn",
      scope: "shared",
      period: "daily",
      spentUsd: 25.25,
      hardLimitUsd: 40,
      softLimitUsd: 20,
      remainingUsd: 14.74,
      utilizationRatio: 0.631,
      resetsAt: "2027-01-01T00:00:00Z",
      reason: "OpenAI daily budget at 63% ($14.74 left of $40.00)",
    },
    google: okSnap("google"),
  },
};

describe("provider-limits web helpers", () => {
  test("picks fallback available model when preferred provider is blocked", () => {
    const picked = pickAvailableModel(
      MODELS,
      LIVE_LIKE_LIMITS,
      "claude-sonnet-5-6",
    );
    expect(picked?.id).toBe("gpt-6.2-sol");

    const okPicked = pickAvailableModel(
      MODELS,
      LIVE_LIKE_LIMITS,
      "gpt-6.2-sol",
    );
    expect(okPicked?.id).toBe("gpt-6.2-sol");
  });

  test("produces blocked notice with one-click fallback for blocked and legacy model IDs", () => {
    const notice = deriveComposerBudgetNotice({
      selectedModel: undefined,
      selectedModelId: "claude-sonnet-4-6",
      defaultDeepModelId: "gpt-6.2-sol",
      models: MODELS,
      limits: LIVE_LIKE_LIMITS,
      nowMs: Date.parse("2026-12-31T21:00:00Z"),
    });
    expect(notice?.kind).toBe("blocked");
    if (notice?.kind === "blocked") {
      expect(notice.title).toBe("Anthropic daily cap reached");
      expect(notice.detail).toContain("$40.02 / $40.00");
      expect(notice.fallbackModel?.id).toBe("gpt-6.2-sol");
      expect(notice.allBlocked).toBe(false);
    }
  });

  test("produces critical warning combining shared and provider warnings for OpenAI", () => {
    const notice = deriveComposerBudgetNotice({
      selectedModel: MODELS[1],
      models: MODELS,
      limits: LIVE_LIKE_LIMITS,
      nowMs: Date.parse("2026-12-31T21:00:00Z"),
    });
    expect(notice?.kind).toBe("warning");
    if (notice?.kind === "warning") {
      expect(notice.severity).toBe("critical");
      expect(notice.title).toBe("Shared daily budget at 95%");
      expect(notice.detail).toContain("$3.78 left of $70.00");
      expect(notice.detail).toContain("OpenAI $14.74 left");
    }
  });

  test("formats group status badges and topbar alerts accurately", () => {
    const anthStatus = formatProviderGroupStatus(
      LIVE_LIKE_LIMITS.byProvider.anthropic,
      Date.parse("2026-12-31T21:00:00Z"),
    );
    expect(anthStatus?.tone).toBe("danger");
    expect(anthStatus?.label).toContain("Cap reached");

    const openaiStatus = formatProviderGroupStatus(
      LIVE_LIKE_LIMITS.byProvider.openai,
    );
    expect(openaiStatus).toEqual({ label: "$14.74 left", tone: "warn" });
    expect(
      formatProviderGroupStatus(LIVE_LIKE_LIMITS.byProvider.google),
    ).toBeNull();

    const alert = deriveTopBarBudgetAlert(LIVE_LIKE_LIMITS);
    expect(alert?.tone).toBe("danger");
    expect(alert?.pillText).toBe("Anthropic cap");
    expect(alert?.tooltip).toContain("Shared daily budget at 95%");
  });
});
