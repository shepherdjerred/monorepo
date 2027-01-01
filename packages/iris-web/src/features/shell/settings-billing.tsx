import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { formatBudgetResetTime } from "#src/features/shell/provider-limits.ts";
import { useTRPC } from "#src/sync/trpc.ts";

const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  groq: "Groq",
  xai: "xAI",
  meta: "Meta",
};

const CORE_IRIS_PROVIDERS = new Set(["anthropic", "openai", "google"]);

function formatUsd(amount: number): string {
  if (amount >= 0.01) return `$${amount.toFixed(2)}`;
  if (amount > 0) return `$${amount.toFixed(4)}`;
  return "$0.00";
}

function formatProviderName(provider: string): string {
  return PROVIDER_DISPLAY_NAMES[provider.toLowerCase()] ?? provider;
}

type BudgetItem = {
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

type QuotaItem = {
  readonly provider: string;
  readonly planTier: string | null;
  readonly windows: readonly {
    readonly windowId: string;
    readonly usedPercent: number;
  }[];
};

type BillingData = {
  readonly billingMode: "api" | "subscription";
  readonly keyName: string;
  readonly gatewayUrl: string;
  readonly spend24hUsd: number;
  readonly spendMonthUsd: number;
  readonly byProviderMonth: readonly {
    readonly provider: string;
    readonly costUsd: number;
    readonly requestCount: number;
  }[];
  readonly budgets: readonly BudgetItem[];
  readonly subscriptionQuotas: readonly QuotaItem[];
};

function classifyBudgetVisual(budget: BudgetItem): {
  readonly tone: "normal" | "warn" | "danger";
  readonly badge: string | null;
  readonly rank: number;
} {
  if (
    budget.hardLimitUsd > 0 &&
    (budget.remainingUsd <= 0 || budget.utilizationRatio >= 1)
  ) {
    return { tone: "danger", badge: "Cap reached", rank: 3 };
  }
  if (budget.utilizationRatio >= 0.9) {
    return { tone: "danger", badge: "Near cap", rank: 2 };
  }
  if (budget.softExceeded || budget.utilizationRatio >= 0.75) {
    const badge = budget.utilizationRatio >= 0.75 ? "Near limit" : "Soft limit";
    return { tone: "warn", badge, rank: 1 };
  }
  return { tone: "normal", badge: null, rank: 0 };
}

function formatBudgetLabel(budget: BudgetItem): string {
  const who =
    budget.provider === null
      ? budget.scope === "iris_key"
        ? "Iris key"
        : "Shared"
      : formatProviderName(budget.provider);
  return `${who} · ${budget.period}`;
}

function BillingBudgetBar({ budget }: { readonly budget: BudgetItem }) {
  const pct = Math.min(100, Math.round(budget.utilizationRatio * 100));
  const visual = classifyBudgetVisual(budget);
  const resetLabel = formatBudgetResetTime(budget.resetsAt);
  const badgeClass =
    visual.tone === "danger"
      ? "iris-pill iris-pill-danger"
      : "iris-pill iris-pill-warn";

  return (
    <div className="iris-billing-cap-row">
      <div className="iris-billing-cap-head">
        <span className="iris-billing-cap-name">
          <span>{formatBudgetLabel(budget)}</span>
          {visual.badge === null ? null : (
            <span className={badgeClass}>{visual.badge}</span>
          )}
        </span>
        <span className="iris-billing-cap-meta">
          {formatUsd(budget.spentUsd)} / {formatUsd(budget.hardLimitUsd)}
          {resetLabel === null ? "" : ` · resets ${resetLabel}`}
        </span>
      </div>
      <div className="iris-context-bar" aria-hidden="true">
        <div
          className="iris-context-bar-fill"
          data-tone={visual.tone}
          style={{ width: `${String(pct)}%` }}
        />
      </div>
    </div>
  );
}

function sortBudgetsByUrgency(budgets: readonly BudgetItem[]): BudgetItem[] {
  return [...budgets].toSorted((a, b) => {
    const rankDiff =
      classifyBudgetVisual(b).rank - classifyBudgetVisual(a).rank;
    if (rankDiff !== 0) return rankDiff;
    if ((a.provider === null) !== (b.provider === null)) {
      return a.provider === null ? -1 : 1;
    }
    return b.utilizationRatio - a.utilizationRatio;
  });
}

function partitionBudgets(budgets: readonly BudgetItem[]): {
  readonly primary: readonly BudgetItem[];
  readonly secondary: readonly BudgetItem[];
} {
  const primary: BudgetItem[] = [];
  const secondary: BudgetItem[] = [];
  for (const budget of budgets) {
    const visual = classifyBudgetVisual(budget);
    const isCoreDaily =
      budget.period === "daily" &&
      (budget.provider === null ||
        CORE_IRIS_PROVIDERS.has(budget.provider.toLowerCase()));
    if (isCoreDaily || visual.rank > 0) {
      primary.push(budget);
    } else {
      secondary.push(budget);
    }
  }
  return {
    primary: sortBudgetsByUrgency(primary),
    secondary: sortBudgetsByUrgency(secondary),
  };
}

function SubscriptionQuotasDetails({
  quotas,
}: {
  readonly quotas: readonly QuotaItem[];
}) {
  if (quotas.length === 0) return null;
  return (
    <details className="iris-billing-subs">
      <summary className="iris-message-meta">
        Workstation subscriptions (separate from Iris API)
      </summary>
      <ul className="iris-billing-sub-list" role="list">
        {quotas.map((quota) => (
          <li key={quota.provider} className="iris-billing-sub-row">
            <span className="iris-billing-sub-name">
              {formatProviderName(quota.provider)}
              {quota.planTier === null ? "" : ` · ${quota.planTier}`}
            </span>
            <span className="iris-billing-sub-windows">
              {quota.windows.map((w) => (
                <span key={w.windowId} className="iris-pill">
                  {w.windowId}: {String(Math.round(w.usedPercent))}%
                </span>
              ))}
            </span>
          </li>
        ))}
      </ul>
    </details>
  );
}

function BillingSummaryBody({ data }: { readonly data: BillingData }) {
  const globalBudget =
    data.budgets.find((b) => b.provider === null && b.period === "daily") ??
    data.budgets.find((b) => b.scope === "iris_key") ??
    data.budgets[0] ??
    null;
  const { primary, secondary } = partitionBudgets(data.budgets);

  return (
    <>
      <dl className="iris-billing-grid">
        <div className="iris-billing-tile">
          <dt>Last 24h</dt>
          <dd>{formatUsd(data.spend24hUsd)}</dd>
        </div>
        <div className="iris-billing-tile">
          <dt>Month to Date</dt>
          <dd>{formatUsd(data.spendMonthUsd)}</dd>
        </div>
        <div className="iris-billing-tile">
          <dt>Remaining Budget</dt>
          <dd>
            {globalBudget === null ? (
              <span className="iris-billing-muted">Uncapped</span>
            ) : (
              <>
                <span>{formatUsd(globalBudget.remainingUsd)}</span>
                <span className="iris-telemetry-sub">
                  of {formatUsd(globalBudget.hardLimitUsd)} (
                  {globalBudget.period})
                </span>
              </>
            )}
          </dd>
        </div>
      </dl>

      {primary.length === 0 ? null : (
        <div className="iris-billing-caps-list">
          {primary.map((budget) => (
            <BillingBudgetBar key={budget.id} budget={budget} />
          ))}
        </div>
      )}

      {secondary.length === 0 ? null : (
        <details className="iris-billing-subs">
          <summary className="iris-message-meta">
            Other monthly &amp; provider caps ({String(secondary.length)})
          </summary>
          <div className="iris-billing-caps-list iris-billing-caps-secondary">
            {secondary.map((budget) => (
              <BillingBudgetBar key={budget.id} budget={budget} />
            ))}
          </div>
        </details>
      )}

      {data.byProviderMonth.length === 0 ? null : (
        <div className="iris-billing-providers">
          {data.byProviderMonth.map((item) => (
            <span key={item.provider} className="iris-pill">
              {formatProviderName(item.provider)} · {formatUsd(item.costUsd)} (
              {String(item.requestCount)})
            </span>
          ))}
        </div>
      )}

      <SubscriptionQuotasDetails quotas={data.subscriptionQuotas} />
    </>
  );
}

export function SettingsBillingSection({ open }: { readonly open: boolean }) {
  const trpc = useTRPC();
  const billingQuery = useQuery({
    ...trpc.host.billingSummary.queryOptions(),
    enabled: open,
    refetchInterval: open ? 30_000 : false,
  });

  const data = billingQuery.data;
  const gatewayUrl = data?.gatewayUrl ?? "";

  return (
    <div className="iris-ui-stack">
      <div className="iris-billing-head">
        <div className="iris-billing-title-group">
          <strong>Usage &amp; Billing</strong>
          <span className="iris-pill iris-pill-accent">
            {data?.billingMode === "subscription"
              ? "Subscription"
              : "API Credits"}
          </span>
        </div>
        {gatewayUrl === "" ? null : (
          <a
            href={gatewayUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="iris-billing-link"
          >
            <span>LLM Gateway</span>
            <ExternalLink size={12} aria-hidden="true" />
          </a>
        )}
      </div>

      <p className="iris-message-meta" style={{ margin: 0 }}>
        Iris routes through LLM Gateway using the{" "}
        <code>{data?.keyName ?? "iris"}</code> API virtual key. Providers are
        disabled automatically when their spend cap is reached.
      </p>

      {data === undefined ? (
        <p className="iris-message-meta" style={{ margin: 0 }}>
          Loading gateway usage…
        </p>
      ) : (
        <BillingSummaryBody data={data} />
      )}
    </div>
  );
}
