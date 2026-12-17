import { defineConfig } from "@shepherdjerred/config";
import { createFlagConfigSource } from "@shepherdjerred/feature-flags/config-source.ts";
import {
  flagValueKind,
  flagValueSchema,
} from "@shepherdjerred/feature-flags/flag-value-schemas.ts";
import { METRIC_IDS } from "@shepherdjerred/ops-model/metric-ids.ts";
import { OPS_POLICY } from "@shepherdjerred/ops-model/policy.ts";
import { severityFromCount } from "@shepherdjerred/ops-model/severity.ts";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";
import { metric } from "#activities/ops/ops-types.ts";

const LEDGER_FLAG = "temporal-api-credit-ledger";
export function readApiCreditLedger() {
  const resolver = defineConfig({
    definition: {
      ledger: {
        schema: flagValueSchema(LEDGER_FLAG),
        sources: ["flag", "default"],
        default: JSON.stringify({
          receiptsReconciledAt: null,
          credits: { openai: null, anthropic: null },
          receipts: [],
        }),
        names: { flag: LEDGER_FLAG },
      },
    },
    sources: {
      flag: createFlagConfigSource({
        targetingKey: "temporal-ops-ai",
        kinds: { ledger: flagValueKind(LEDGER_FLAG) },
        requireFreshSnapshot: true,
      }),
    },
  });
  return resolver.value("ledger");
}

type CreditLedger = Awaited<ReturnType<typeof readApiCreditLedger>>;
type CreditProvider = keyof CreditLedger["credits"];
type CreditSnapshot = NonNullable<CreditLedger["credits"][CreditProvider]>;

function creditIsStale(credit: CreditSnapshot, now: number): boolean {
  const age = now - Date.parse(credit.verifiedAt);
  return (
    age < 0 ||
    age >= OPS_POLICY.apiFreeCreditFreshnessMs ||
    (credit.renewsAt != null && Date.parse(credit.renewsAt) <= now) ||
    (credit.expiresAt != null && Date.parse(credit.expiresAt) <= now)
  );
}

function creditTitle(input: {
  readonly label: string;
  readonly stale: boolean;
  readonly exhausted: boolean;
  readonly low: boolean;
  readonly outstandingBalanceUsd: number;
}): string {
  const { label, stale, exhausted, low, outstandingBalanceUsd } = input;
  if (stale) return `${label} free API credits need a new reading`;
  const debtNote =
    outstandingBalanceUsd > 0
      ? ` ($${outstandingBalanceUsd.toFixed(2)} balance due)`
      : "";
  if (exhausted) return `${label} free API credits exhausted${debtNote}`;
  if (low) return `${label} free API credits are low${debtNote}`;
  return `${label} free API credits${debtNote}`;
}

function creditSignal(
  provider: CreditProvider,
  credit: CreditSnapshot | null | undefined,
  now: number,
): SignalInput {
  const label = provider === "openai" ? "OpenAI" : "Anthropic";
  const signal = {
    id: `ai:api-credit:${provider}`,
    source: "ai",
    section: "ai",
    kind: "api-credit",
  } as const;
  if (credit == null) {
    return {
      ...signal,
      severity: "unknown",
      needsMe: false,
      title: `${label} free API credits unverified`,
      attributes: { provider },
    };
  }
  const balanceUsd = credit.balanceCents / 100;
  const outstandingBalanceUsd = credit.outstandingBalanceCents / 100;
  const stale = creditIsStale(credit, now);
  const exhausted = credit.balanceCents === 0;
  const hasDebt = credit.outstandingBalanceCents > 0;
  const low = balanceUsd <= OPS_POLICY.apiFreeCreditWarningUsd;
  const warn = !stale && (exhausted || hasDebt || low);
  return {
    ...signal,
    severity: stale ? "unknown" : warn ? "warning" : "ok",
    needsMe: warn,
    title: creditTitle({
      label,
      stale,
      exhausted,
      low,
      outstandingBalanceUsd,
    }),
    attributes: {
      provider,
      verifiedAt: credit.verifiedAt,
      ...(credit.renewsAt == null ? {} : { renewsAt: credit.renewsAt }),
      ...(credit.expiresAt == null ? {} : { expiresAt: credit.expiresAt }),
      stale,
      ...(stale
        ? {}
        : {
            balanceUsd,
            exhausted,
            ...(hasDebt ? { outstandingBalanceUsd } : {}),
          }),
    },
  };
}

export function mapApiCreditLedger(
  ledger: CreditLedger | undefined,
  now: Date,
) {
  const monthStart = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1);
  const reconciledAt = ledger?.receiptsReconciledAt;
  const reconciliationTime =
    reconciledAt == null ? Number.NaN : Date.parse(reconciledAt);
  const reconciled =
    reconciliationTime >= monthStart && reconciliationTime <= now.getTime();
  const spent =
    reconciled && ledger !== undefined
      ? ledger.receipts.reduce(
          (cents, receipt) =>
            Date.parse(receipt.purchasedAt) >= monthStart
              ? cents + receipt.amountCents
              : cents,
          0,
        ) / 100
      : null;
  const severity =
    spent === null
      ? "unknown"
      : severityFromCount(spent, {
          warning: OPS_POLICY.paidApiBudgetWarningUsd,
          error: OPS_POLICY.monthlyPaidApiBudgetUsd + 0.01,
        });
  const signals = (["openai", "anthropic"] as const).map((provider) =>
    creditSignal(provider, ledger?.credits[provider], now.getTime()),
  );
  if (spent !== null && (severity === "warning" || severity === "error")) {
    signals.push({
      id: "ai:budget",
      source: "ai",
      section: "ai",
      kind: "budget",
      severity,
      needsMe: true,
      title: `Paid API charges total $${spent.toFixed(2)} of $${String(OPS_POLICY.monthlyPaidApiBudgetUsd)} this month`,
    });
  }
  return {
    signals,
    cashMetric: metric({
      section: "ai",
      source: "ai",
      id: METRIC_IDS.aiPaidTopUpsUsd,
      label: "Paid API charges (MTD)",
      value: spent,
      unit: "usd",
      severity,
    }),
  };
}
