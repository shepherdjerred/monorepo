import {
  IRIS_PROVIDERS,
  PROVIDER_LABELS,
  formatBudgetSubject,
  formatCompactUsd,
  inferProviderFromModelId,
  toIrisProviderId,
  type BudgetLikeItem,
  type IrisProviderId,
  type IrisProviderLimits,
  type ProviderLimitSeverity,
  type ProviderLimitSnapshot,
  type ProviderLimitState,
} from "@shepherdjerred/iris-protocol/provider-limits";
import { getModel } from "@shepherdjerred/llm-models";

const WARNING_RATIO_THRESHOLD = 0.75;
const CRITICAL_RATIO_THRESHOLD = 0.9;

const SEVERITY_RANK: Readonly<Record<ProviderLimitSeverity, number>> = {
  none: 0,
  warn: 1,
  critical: 2,
  blocked: 3,
};

export function resolveModelProvider(modelId: string): IrisProviderId | null {
  const entry = getModel(modelId);
  if (entry !== undefined) {
    const matched = toIrisProviderId(entry.provider);
    if (matched !== null) return matched;
  }
  return inferProviderFromModelId(modelId);
}

function classifyBudget(budget: BudgetLikeItem): {
  readonly status: ProviderLimitState;
  readonly severity: ProviderLimitSeverity;
} {
  if (
    budget.hardLimitUsd > 0 &&
    (budget.remainingUsd <= 0 || budget.utilizationRatio >= 1)
  ) {
    return { status: "blocked", severity: "blocked" };
  }
  if (budget.utilizationRatio >= CRITICAL_RATIO_THRESHOLD) {
    return { status: "warning", severity: "critical" };
  }
  if (
    budget.softExceeded ||
    budget.utilizationRatio >= WARNING_RATIO_THRESHOLD
  ) {
    return { status: "warning", severity: "warn" };
  }
  return { status: "ok", severity: "none" };
}

function formatBudgetReason(
  provider: IrisProviderId | null,
  budget: BudgetLikeItem,
  severity: ProviderLimitSeverity,
): string | null {
  const subject = formatBudgetSubject(provider, budget.scope, budget.period);
  if (severity === "blocked") {
    return `${subject} cap reached (${formatCompactUsd(budget.spentUsd)} / ${formatCompactUsd(budget.hardLimitUsd)})`;
  }
  if (severity === "critical" || severity === "warn") {
    const pct = Math.round(budget.utilizationRatio * 100);
    const left = formatCompactUsd(budget.remainingUsd);
    const hard = formatCompactUsd(budget.hardLimitUsd);
    return `${subject} budget at ${String(pct)}% (${left} left of ${hard})`;
  }
  return null;
}

function emptyOkSnapshot(
  provider: IrisProviderId | null,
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

function compareBudgetPriority(
  a: {
    readonly budget: BudgetLikeItem;
    readonly severity: ProviderLimitSeverity;
  },
  b: {
    readonly budget: BudgetLikeItem;
    readonly severity: ProviderLimitSeverity;
  },
): number {
  const sevDiff = SEVERITY_RANK[b.severity] - SEVERITY_RANK[a.severity];
  if (sevDiff !== 0) return sevDiff;
  const ratioDiff = b.budget.utilizationRatio - a.budget.utilizationRatio;
  if (ratioDiff !== 0) return ratioDiff;
  if (a.budget.period !== b.budget.period) {
    return a.budget.period === "daily" ? -1 : 1;
  }
  if (a.budget.scope !== b.budget.scope) {
    return a.budget.scope === "iris_key" ? -1 : 1;
  }
  return 0;
}

function evaluateBudgetSet(
  provider: IrisProviderId | null,
  budgets: readonly BudgetLikeItem[],
): ProviderLimitSnapshot {
  if (budgets.length === 0) return emptyOkSnapshot(provider);
  const ranked = budgets
    .map((budget) => ({ budget, ...classifyBudget(budget) }))
    .toSorted(compareBudgetPriority);
  const top = ranked[0];
  if (top === undefined) return emptyOkSnapshot(provider);
  return {
    provider,
    status: top.status,
    severity: top.severity,
    scope: top.budget.scope,
    period: top.budget.period,
    spentUsd: top.budget.spentUsd,
    hardLimitUsd: top.budget.hardLimitUsd,
    softLimitUsd: top.budget.softLimitUsd,
    remainingUsd: top.budget.remainingUsd,
    utilizationRatio: top.budget.utilizationRatio,
    resetsAt: top.budget.resetsAt,
    reason: formatBudgetReason(provider, top.budget, top.severity),
  };
}

function evaluateSingleProvider(options: {
  readonly provider: IrisProviderId;
  readonly budgets: readonly BudgetLikeItem[];
  readonly globalSnapshot: ProviderLimitSnapshot;
  readonly keyEnabled: boolean;
  readonly normalizedAllowed: ReadonlySet<string>;
}): ProviderLimitSnapshot {
  const { provider, budgets, globalSnapshot, keyEnabled, normalizedAllowed } =
    options;
  if (!keyEnabled) {
    return { ...globalSnapshot, provider };
  }
  if (normalizedAllowed.size > 0 && !normalizedAllowed.has(provider)) {
    return {
      ...emptyOkSnapshot(provider),
      status: "blocked",
      severity: "blocked",
      scope: "key_policy",
      reason: `${PROVIDER_LABELS[provider]} is disabled for the Iris key in LLM Gateway`,
    };
  }
  const providerBudgets = budgets.filter(
    (b) => b.provider?.toLowerCase() === provider,
  );
  const providerSnapshot = evaluateBudgetSet(provider, providerBudgets);
  if (providerSnapshot.status === "blocked") {
    return providerSnapshot;
  }
  if (globalSnapshot.status === "blocked") {
    return { ...globalSnapshot, provider };
  }
  return providerSnapshot;
}

export function evaluateProviderLimits(input: {
  readonly budgets: readonly BudgetLikeItem[];
  readonly keyEnabled?: boolean;
  readonly allowedProviders?: readonly string[];
}): IrisProviderLimits {
  const keyEnabled = input.keyEnabled ?? true;
  const normalizedAllowed = new Set(
    (input.allowedProviders ?? []).map((p) => p.toLowerCase()),
  );
  const globalSnapshot: ProviderLimitSnapshot = keyEnabled
    ? evaluateBudgetSet(
        null,
        input.budgets.filter((b) => b.provider === null),
      )
    : {
        ...emptyOkSnapshot(null),
        status: "blocked",
        severity: "blocked",
        scope: "key_policy",
        reason: "Iris API key is disabled in LLM Gateway",
      };

  const anthropic = evaluateSingleProvider({
    provider: "anthropic",
    budgets: input.budgets,
    globalSnapshot,
    keyEnabled,
    normalizedAllowed,
  });
  const openai = evaluateSingleProvider({
    provider: "openai",
    budgets: input.budgets,
    globalSnapshot,
    keyEnabled,
    normalizedAllowed,
  });
  const google = evaluateSingleProvider({
    provider: "google",
    budgets: input.budgets,
    globalSnapshot,
    keyEnabled,
    normalizedAllowed,
  });

  return {
    global: globalSnapshot,
    byProvider: { anthropic, openai, google },
  };
}

export function formatBlockedProviderMessage(
  snapshot: ProviderLimitSnapshot,
  limits: IrisProviderLimits,
): string {
  const base = snapshot.reason ?? "AI provider spend cap reached";
  const alternatives = IRIS_PROVIDERS.filter(
    (p) => limits.byProvider[p].status !== "blocked",
  ).map((p) => PROVIDER_LABELS[p]);
  if (alternatives.length === 0) {
    return `${base}. Wait for the budget window to reset or raise the cap in LLM Gateway.`;
  }
  return `${base}. Switch to ${alternatives.join(" or ")} to continue.`;
}
