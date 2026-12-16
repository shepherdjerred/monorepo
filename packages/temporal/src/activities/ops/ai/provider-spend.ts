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

type AccountUsage = {
  readonly key: string;
  readonly accountId: string | undefined;
  readonly account: string;
  readonly archived: boolean;
  readonly monthToDateUsd: number;
};

type AccountCap = {
  readonly key: string;
  readonly accountId: string | undefined;
  readonly account: string;
  readonly capUsd: number;
  readonly capStatus: CapStatus;
  readonly explicitStatus: boolean;
};

type AccountRow = {
  readonly key: string;
  readonly accountId: string | undefined;
  readonly account: string;
  readonly monthToDateUsd: number | undefined;
  readonly cap: AccountCap | undefined;
};

function providerLabel(provider: BillingProvider): string {
  return provider === "openai" ? "OpenAI" : "Anthropic";
}

function nonEmpty(value: string | undefined): string | undefined {
  return value !== undefined && value.length > 0 ? value : undefined;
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
  if (raw === undefined || raw === "") {
    return { capStatus: "api-managed", explicitStatus: false };
  }
  return { capStatus: "unverified", explicitStatus: true };
}

function sampleIdentity(
  provider: BillingProvider,
  sample: PrometheusSample,
): {
  readonly key: string;
  readonly accountId: string | undefined;
  readonly account: string;
} | null {
  const account = nonEmpty(sample.metric["account"]);
  if (
    account === undefined ||
    sample.metric["provider"] !== provider ||
    !Number.isFinite(sample.value)
  ) {
    return null;
  }
  const accountId = nonEmpty(sample.metric["account_id"]);
  return { key: accountId ?? account, accountId, account };
}

function accountUsage(
  provider: BillingProvider,
  samples: readonly PrometheusSample[] = [],
): Map<string, AccountUsage> {
  const values = new Map<string, AccountUsage>();
  for (const sample of samples) {
    const identity = sampleIdentity(provider, sample);
    if (identity === null) continue;
    const archived = sample.metric["account_status"] === "archived";
    const existing = values.get(identity.key);
    values.set(identity.key, {
      ...identity,
      archived:
        existing === undefined ? archived : existing.archived && archived,
      monthToDateUsd: (existing?.monthToDateUsd ?? 0) + sample.value,
    });
  }
  return values;
}

function accountCaps(
  provider: BillingProvider,
  samples: readonly PrometheusSample[] = [],
): Map<string, AccountCap> {
  const caps = new Map<string, AccountCap>();
  for (const sample of samples) {
    const identity = sampleIdentity(provider, sample);
    if (identity === null) continue;
    const { capStatus, explicitStatus } = parseCapStatus(
      sample.metric["cap_status"],
    );
    const existing = caps.get(identity.key);
    if (!explicitStatus && existing?.explicitStatus === true) {
      continue;
    }
    caps.set(identity.key, {
      ...identity,
      capUsd: sample.value,
      capStatus,
      explicitStatus,
    });
  }
  return caps;
}

function uniqueActiveKeysByName(
  activeUsage: readonly AccountUsage[],
): Map<string, string | null> {
  const byName = new Map<string, string | null>();
  for (const entry of activeUsage) {
    const previous = byName.get(entry.account);
    byName.set(entry.account, previous === undefined ? entry.key : null);
  }
  return byName;
}

function activeAccountRows(
  usage: ReadonlyMap<string, AccountUsage>,
  caps: ReadonlyMap<string, AccountCap>,
  fresh: boolean,
): readonly AccountRow[] {
  const activeUsage = [...usage.values()].filter((entry) => !entry.archived);
  const uniqueByName = uniqueActiveKeysByName(activeUsage);
  const consumedCapKeys = new Set<string>();
  const rows: AccountRow[] = [];

  for (const entry of activeUsage) {
    let cap = caps.get(entry.key);
    if (cap !== undefined) {
      consumedCapKeys.add(cap.key);
    } else if (uniqueByName.get(entry.account) === entry.key) {
      const byNameCap = caps.get(entry.account);
      if (byNameCap !== undefined && byNameCap.accountId === undefined) {
        cap = byNameCap;
        consumedCapKeys.add(byNameCap.key);
      }
    }
    rows.push({
      key: entry.key,
      accountId: entry.accountId,
      account: entry.account,
      monthToDateUsd: fresh ? entry.monthToDateUsd : undefined,
      cap,
    });
  }

  for (const cap of caps.values()) {
    if (consumedCapKeys.has(cap.key)) continue;
    rows.push({
      key: cap.key,
      accountId: cap.accountId,
      account: cap.account,
      monthToDateUsd: fresh ? 0 : undefined,
      cap,
    });
  }

  return rows.sort((a, b) => a.key.localeCompare(b.key));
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
  readonly row: AccountRow;
  readonly fresh: boolean;
}): SignalInput {
  const { provider, row, fresh } = input;
  const { key, accountId, account, monthToDateUsd, cap } = row;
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
    id: `ai:api-project-spend:${provider}:${key}`,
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
      ...(accountId === undefined ? {} : { accountId }),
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
    const usage = accountUsage(provider, samples.billedMtd);
    const caps = accountCaps(provider, samples.projectCaps);
    const rows = activeAccountRows(usage, caps, fresh);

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
                (sum, entry) => sum + entry.monthToDateUsd,
                0,
              ),
            }
          : {}),
      },
    };
    const projectSignals = rows.map((row) =>
      projectSpendSignal({ provider, row, fresh }),
    );
    return [providerSignal, ...projectSignals];
  });
}
