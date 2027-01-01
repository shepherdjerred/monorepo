export type IrisProviderId = "anthropic" | "openai" | "google";

export type ProviderLimitState = "ok" | "warning" | "blocked";

export type ProviderLimitSeverity = "none" | "warn" | "critical" | "blocked";

export type BudgetLikeItem = {
  readonly id: string;
  readonly scope: "iris_key" | "shared";
  readonly provider: string | null;
  readonly period: string;
  readonly softLimitUsd: number | null;
  readonly hardLimitUsd: number;
  readonly spentUsd: number;
  readonly remainingUsd: number;
  readonly utilizationRatio: number;
  readonly resetsAt: string | null;
  readonly softExceeded: boolean;
};

export type ProviderLimitSnapshot = {
  readonly provider: IrisProviderId | null;
  readonly status: ProviderLimitState;
  readonly severity: ProviderLimitSeverity;
  readonly scope: "iris_key" | "shared" | "key_policy" | null;
  readonly period: string | null;
  readonly spentUsd: number | null;
  readonly hardLimitUsd: number | null;
  readonly softLimitUsd: number | null;
  readonly remainingUsd: number | null;
  readonly utilizationRatio: number | null;
  readonly resetsAt: string | null;
  readonly reason: string | null;
};

export type IrisProviderLimits = {
  readonly global: ProviderLimitSnapshot;
  readonly byProvider: Readonly<Record<IrisProviderId, ProviderLimitSnapshot>>;
};

export const IRIS_PROVIDERS: readonly IrisProviderId[] = [
  "anthropic",
  "openai",
  "google",
];

export const PROVIDER_LABELS: Readonly<Record<IrisProviderId, string>> = {
  anthropic: "Anthropic",
  openai: "OpenAI",
  google: "Google",
};

export function toIrisProviderId(value: string): IrisProviderId | null {
  if (value === "anthropic" || value === "openai" || value === "google") {
    return value;
  }
  return null;
}

export function inferProviderFromModelId(
  modelId: string,
): IrisProviderId | null {
  const lower = modelId.toLowerCase();
  if (lower.includes("claude")) return "anthropic";
  if (lower.includes("gemini")) return "google";
  if (
    lower.startsWith("gpt") ||
    lower.startsWith("o1") ||
    lower.startsWith("o3") ||
    lower.startsWith("o4")
  ) {
    return "openai";
  }
  return null;
}

export function formatCompactUsd(amount: number): string {
  if (amount === 0) return "$0";
  if (amount >= 0.01) return `$${amount.toFixed(2)}`;
  return `$${amount.toFixed(4)}`;
}

export function formatBudgetSubject(
  provider: IrisProviderId | null,
  scope: "iris_key" | "shared" | "key_policy" | null,
  period: string | null,
): string {
  const base =
    provider === null
      ? scope === "iris_key"
        ? "Iris key"
        : "Shared"
      : PROVIDER_LABELS[provider];
  return period === null ? base : `${base} ${period}`;
}
