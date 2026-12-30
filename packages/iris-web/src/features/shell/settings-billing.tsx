import { useQuery } from "@tanstack/react-query";
import { ExternalLink } from "lucide-react";
import { useTRPC } from "#src/sync/trpc.ts";

export type BillingFooterSummary = {
  readonly billingMode: "api" | "subscription";
  readonly spend24hUsd: number;
  readonly remainingBudgetUsd: number | null;
  readonly hardLimitUsd: number | null;
};

const PROVIDER_DISPLAY_NAMES: Readonly<Record<string, string>> = {
  openai: "OpenAI",
  anthropic: "Anthropic",
  google: "Google",
  xai: "xAI",
  meta: "Meta",
};

function formatUsd(amount: number): string {
  if (amount >= 0.01) return `$${amount.toFixed(2)}`;
  if (amount > 0) return `$${amount.toFixed(4)}`;
  return "$0.00";
}

function formatResetDate(iso: string | null): string {
  if (iso === null) return "";
  return new Date(iso).toLocaleDateString([], {
    month: "short",
    day: "numeric",
  });
}

function formatProviderName(provider: string): string {
  return PROVIDER_DISPLAY_NAMES[provider.toLowerCase()] ?? provider;
}

type BudgetItem = {
  readonly scope: "iris_key" | "shared";
  readonly period: string;
  readonly hardLimitUsd: number;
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

function BillingBudgetBar({ budget }: { readonly budget: BudgetItem }) {
  const pct = Math.min(100, Math.round(budget.utilizationRatio * 100));
  const tone =
    pct >= 95 ? "danger" : budget.softExceeded || pct >= 75 ? "warn" : "normal";
  return (
    <div className="iris-context-meter">
      <div className="iris-ui-row" style={{ justifyContent: "space-between" }}>
        <span className="iris-message-meta">
          {budget.scope === "iris_key"
            ? "Iris key budget"
            : "Shared API budget"}{" "}
          · {String(pct)}% used
        </span>
        {budget.resetsAt === null ? null : (
          <span className="iris-message-meta">
            Resets {formatResetDate(budget.resetsAt)}
          </span>
        )}
      </div>
      <div className="iris-context-bar" aria-hidden="true">
        <div
          className="iris-context-bar-fill"
          data-tone={tone}
          style={{ width: `${String(pct)}%` }}
        />
      </div>
    </div>
  );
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
  const primaryBudget =
    data.budgets.find((b) => b.scope === "iris_key") ?? data.budgets[0] ?? null;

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
            {primaryBudget === null ? (
              <span className="iris-billing-muted">Uncapped</span>
            ) : (
              <>
                <span>{formatUsd(primaryBudget.remainingUsd)}</span>
                <span className="iris-telemetry-sub">
                  of {formatUsd(primaryBudget.hardLimitUsd)} (
                  {primaryBudget.period})
                </span>
              </>
            )}
          </dd>
        </div>
      </dl>

      {primaryBudget === null ? null : (
        <BillingBudgetBar budget={primaryBudget} />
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
        <code>{data?.keyName ?? "iris"}</code> API virtual key (paid API usage,
        separate from workstation subscriptions).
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
