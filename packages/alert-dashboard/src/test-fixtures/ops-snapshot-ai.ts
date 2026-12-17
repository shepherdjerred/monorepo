import type { Temporal } from "@js-temporal/polyfill";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";

type FixtureApiSpendOptions = {
  readonly healthy?: boolean;
};

export function fixtureApiSpendSignals(
  now: Temporal.Instant,
  options?: FixtureApiSpendOptions,
): SignalInput[] {
  const healthy = options?.healthy ?? false;
  const okFields = {
    source: "ai",
    section: "ai",
    severity: "ok",
    needsMe: false,
  } as const;
  const verifiedAt = now.subtract({ hours: 3 }).toString();
  const cycleDate = now.add({ hours: 480 }).toString();

  const anthropicCredit: SignalInput = healthy
    ? {
        ...okFields,
        id: "ai:api-credit:anthropic",
        kind: "api-credit",
        title: "Anthropic free API credits",
        attributes: {
          provider: "anthropic",
          balanceUsd: 138,
          exhausted: false,
          stale: false,
          verifiedAt,
          renewsAt: cycleDate,
        },
      }
    : {
        source: "ai",
        section: "ai",
        id: "ai:api-credit:anthropic",
        kind: "api-credit",
        severity: "warning",
        needsMe: true,
        title: "Anthropic free API credits exhausted ($0.19 balance due)",
        attributes: {
          provider: "anthropic",
          balanceUsd: 0,
          exhausted: true,
          outstandingBalanceUsd: 0.19,
          stale: false,
          verifiedAt,
          renewsAt: cycleDate,
        },
      };

  const accounts: SignalInput[] = [
    {
      ...okFields,
      id: "ai:api-project-spend:openai:Temporal / renovate-enrichment",
      kind: "api-project-spend",
      title: "Temporal / renovate-enrichment",
      attributes: {
        provider: "openai",
        account: "Temporal / renovate-enrichment",
        monthToDateUsd: 11.35,
        capUsd: 30,
        remainingUsd: 18.65,
        capStatus: "api-managed",
      },
    },
    ...(healthy
      ? []
      : ([
          {
            ...okFields,
            id: "ai:api-project-spend:anthropic:prod",
            kind: "api-project-spend",
            title: "prod",
            attributes: {
              provider: "anthropic",
              account: "prod",
              monthToDateUsd: 6.4,
              capUsd: 10,
              remainingUsd: 3.6,
              capStatus: "manually-verified",
            },
          },
          {
            source: "ai",
            section: "ai",
            id: "ai:api-project-spend:anthropic:default",
            kind: "api-project-spend",
            severity: "warning",
            needsMe: true,
            title: "Anthropic default: unverified monthly cap ($55.60 MTD)",
            detail:
              "Active Anthropic billing account has $55.60 MTD spend with no verified monthly cap.",
            attributes: {
              provider: "anthropic",
              account: "default",
              monthToDateUsd: 55.6,
              capStatus: "unverified",
            },
          },
        ] satisfies SignalInput[])),
  ];

  return [
    {
      ...okFields,
      id: "ai:api-provider-spend:openai",
      kind: "api-provider-spend",
      title: "OpenAI API usage this month",
      attributes: { provider: "openai", monthToDateUsd: 44.3 },
    },
    {
      ...okFields,
      id: "ai:api-credit:openai",
      kind: "api-credit",
      title: "OpenAI free API credits",
      attributes: {
        provider: "openai",
        balanceUsd: 155.7,
        exhausted: false,
        stale: false,
        verifiedAt,
        expiresAt: cycleDate,
      },
    },
    {
      ...okFields,
      id: "ai:api-provider-spend:anthropic",
      kind: "api-provider-spend",
      title: "Anthropic API usage this month",
      attributes: { provider: "anthropic", monthToDateUsd: 62 },
    },
    anthropicCredit,
    ...accounts,
  ];
}
