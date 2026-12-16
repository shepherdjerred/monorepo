import type { PrometheusSample } from "@shepherdjerred/ops-clients/prometheus.ts";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";

const BILLING_FRESHNESS_MS = 2 * 60 * 60 * 1000;
const PROVIDERS = ["openai", "anthropic"] as const;

type BillingProvider = (typeof PROVIDERS)[number];
type CapStatus = "api-managed" | "manually-verified" | "unverified";

type SpendSamples = {
  readonly billedMtd?: readonly PrometheusSample[] | undefined;
  readonly billedFreshness?: readonly PrometheusSample[] | undefined;
  readonly projectCaps?: readonly PrometheusSample[] | undefined;
};

type AccountCap = {
  readonly capUsd: number;
  readonly capStatus: CapStatus;
  readonly explicitStatus: boolean;
};

function providerLabel(provider: BillingProvider): string {
  return provider === "openai" ? "OpenAI" : "Anthropic";
}

function parseCapStatus(raw: string | undefined): {
  readonly capStatus: CapStatus;
  readonly explicitStatus: boolean;
} {
  if (
    raw === "api-managed" ||
    raw === "manually-verified" ||
    raw === "unverified"
  ) {
    return { capStatus: raw, explicitStatus: true };
  }
  return { capStatus: "api-managed", explicitStatus: false };
}

function accountValues(
  provider: BillingProvider,
  samples: readonly PrometheusSample[] = [],
) {
  const values = new Map<string, number>();
  for (const sample of samples) {
    const account = sample.metric["account"];
    if (
      account !== undefined &&
      sample.metric["provider"] === provider &&
      Number.isFinite(sample.value)
    ) {
      values.set(account, sample.value);
    }
  }
  return values;
}

function accountCaps(
  provider: BillingProvider,
  samples: readonly PrometheusSample[] = [],
) {
  const caps = new Map<string, AccountCap>();
  for (const sample of samples) {
    const account = sample.metric["account"];
    if (
      account === undefined ||
      sample.metric["provider"] !== provider ||
      !Number.isFinite(sample.value)
    ) {
      continue;
    }
    const { capStatus, explicitStatus } = parseCapStatus(
      sample.metric["cap_status"],
    );
    const existing = caps.get(account);
    if (!explicitStatus && existing?.explicitStatus === true) {
      continue;
    }
    caps.set(account, { capUsd: sample.value, capStatus, explicitStatus });
  }
  return caps;
}

function remainingAllowanceUsd(capUsd: number, monthToDateUsd: number): number {
  return Number(Math.max(0, capUsd - monthToDateUsd).toFixed(6));
}

function projectSpendWarning(input: {
  readonly label: string;
  readonly account: string;
  readonly fresh: boolean;
  readonly spent: number;
  readonly capUsd: number | undefined;
  readonly capStatus: CapStatus;
}): { readonly title: string; readonly detail: string } | null {
  const { label, account, fresh, spent, capUsd, capStatus } = input;
  if (!fresh) return null;
  if (capUsd !== undefined && spent > capUsd) {
    return {
      title: `${label} ${account}: MTD spend ($${spent.toFixed(2)}) exceeds $${capUsd.toFixed(2)} cap`,
      detail: `MTD spend ($${spent.toFixed(2)}) exceeds configured monthly cap ($${capUsd.toFixed(2)}).`,
    };
  }
  if (spent > 0 && (capUsd === undefined || capStatus === "unverified")) {
    return {
      title: `${label} ${account}: unverified monthly cap ($${spent.toFixed(2)} MTD)`,
      detail:
        capUsd === undefined
          ? `Active ${label} billing account has $${spent.toFixed(2)} MTD spend with no verified monthly cap.`
          : `Active ${label} billing account has $${spent.toFixed(2)} MTD spend against an unverified $${capUsd.toFixed(2)} monthly cap.`,
    };
  }
  return null;
}

function projectSpendSignal(input: {
  readonly provider: BillingProvider;
  readonly account: string;
  readonly fresh: boolean;
  readonly monthToDateUsd: number | undefined;
  readonly cap: AccountCap | undefined;
}): SignalInput {
  const { provider, account, fresh, monthToDateUsd, cap } = input;
  const label = providerLabel(provider);
  const capUsd = cap?.capUsd;
  const capStatus: CapStatus = cap?.capStatus ?? "unverified";
  const remainingUsd =
    monthToDateUsd !== undefined && capUsd !== undefined
      ? remainingAllowanceUsd(capUsd, monthToDateUsd)
      : undefined;
  const warning = projectSpendWarning({
    label,
    account,
    fresh,
    spent: monthToDateUsd ?? 0,
    capUsd,
    capStatus,
  });
  return {
    id: `ai:api-project-spend:${provider}:${account}`,
    source: "ai",
    section: "ai",
    kind: "api-project-spend",
    severity: fresh ? (warning === null ? "ok" : "warning") : "unknown",
    needsMe: warning !== null,
    title: warning?.title ?? account,
    ...(warning === null ? {} : { detail: warning.detail }),
    attributes: {
      provider,
      account,
      capStatus,
      ...(monthToDateUsd === undefined ? {} : { monthToDateUsd }),
      ...(capUsd === undefined ? {} : { capUsd }),
      ...(remainingUsd === undefined ? {} : { remainingUsd }),
    },
  };
}

export function mapProviderSpend(
  samples: SpendSamples,
  monthStart: Date,
  now: Date,
): SignalInput[] {
  const observed = new Map(
    (samples.billedFreshness ?? []).map((sample) => [
      sample.metric["provider"],
      sample.value * 1000,
    ]),
  );
  return PROVIDERS.flatMap((provider) => {
    const timestamp = observed.get(provider) ?? Number.NaN;
    const age = now.getTime() - timestamp;
    const fresh =
      timestamp >= monthStart.getTime() &&
      age >= 0 &&
      age < BILLING_FRESHNESS_MS;
    const usage = accountValues(provider, samples.billedMtd);
    const caps = accountCaps(provider, samples.projectCaps);
    const accounts = new Set([...usage.keys(), ...caps.keys()]);

    const providerSignal: SignalInput = {
      id: `ai:api-provider-spend:${provider}`,
      source: "ai",
      section: "ai",
      kind: "api-provider-spend",
      severity: fresh ? "ok" : "unknown",
      needsMe: false,
      title: `${providerLabel(provider)} API usage this month`,
      attributes: {
        provider,
        ...(fresh
          ? {
              monthToDateUsd: [...usage.values()].reduce(
                (sum, amount) => sum + amount,
                0,
              ),
            }
          : {}),
      },
    };
    const projectSignals = [...accounts].sort().map((account) =>
      projectSpendSignal({
        provider,
        account,
        fresh,
        monthToDateUsd: fresh ? (usage.get(account) ?? 0) : undefined,
        cap: caps.get(account),
      }),
    );
    return [providerSignal, ...projectSignals];
  });
}
