import type { PrometheusSample } from "@shepherdjerred/ops-clients/prometheus.ts";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";
import { isTemporalBillingAccount } from "#shared/llm-billing/openai.ts";

const BILLING_FRESHNESS_MS = 2 * 60 * 60 * 1000;
const PROVIDERS = ["openai", "anthropic"] as const;

type SpendSamples = {
  readonly billedMtd?: readonly PrometheusSample[] | undefined;
  readonly billedFreshness?: readonly PrometheusSample[] | undefined;
  readonly projectCaps?: readonly PrometheusSample[] | undefined;
};

function accountValues(
  provider: string,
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
    const caps = accountValues(provider, samples.projectCaps);
    const accounts = new Set(
      [...usage.keys()].filter((account) => isTemporalBillingAccount(account)),
    );
    for (const account of caps.keys()) accounts.add(account);

    const providerSignal: SignalInput = {
      id: `ai:api-provider-spend:${provider}`,
      source: "ai",
      section: "ai",
      kind: "api-provider-spend",
      severity: fresh ? "ok" : "unknown",
      needsMe: false,
      title: `${provider === "openai" ? "OpenAI" : "Anthropic"} API usage this month`,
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
    const projectSignals: SignalInput[] = [...accounts]
      .sort()
      .map((account) => {
        const cap = caps.get(account);
        return {
          id: `ai:api-project-spend:${provider}:${account}`,
          source: "ai",
          section: "ai",
          kind: "api-project-spend",
          severity: fresh ? "ok" : "unknown",
          needsMe: false,
          title: account,
          attributes: {
            provider,
            ...(fresh ? { monthToDateUsd: usage.get(account) ?? 0 } : {}),
            ...(cap === undefined ? {} : { capUsd: cap }),
          },
        };
      });
    return [providerSignal, ...projectSignals];
  });
}
