import type { Temporal } from "@js-temporal/polyfill";
import type { SignalInput } from "@shepherdjerred/ops-model/snapshot.ts";

export function fixtureApiSpendSignals(now: Temporal.Instant): SignalInput[] {
  const fields = {
    source: "ai",
    section: "ai",
    severity: "ok",
    needsMe: false,
  } as const;
  return [
    ...(
      [
        ["openai", 44.3, 155.7],
        ["anthropic", 62, 138],
      ] as const
    ).flatMap(([provider, monthToDateUsd, balanceUsd]) => [
      {
        ...fields,
        id: `ai:api-provider-spend:${provider}`,
        kind: "api-provider-spend",
        title: `${provider} API usage this month`,
        attributes: { provider, monthToDateUsd },
      },
      {
        ...fields,
        id: `ai:api-credit:${provider}`,
        kind: "api-credit",
        title: `${provider} free API credits`,
        attributes: {
          provider,
          balanceUsd,
          verifiedAt: now.subtract({ hours: 3 }).toString(),
          ...(provider === "openai"
            ? { expiresAt: now.add({ hours: 480 }).toString() }
            : { renewsAt: now.add({ hours: 480 }).toString() }),
        },
      },
    ]),
    {
      ...fields,
      id: "ai:api-project-spend:openai:Temporal / renovate-enrichment",
      kind: "api-project-spend",
      title: "Temporal / renovate-enrichment",
      attributes: { provider: "openai", monthToDateUsd: 11.35, capUsd: 30 },
    },
  ];
}
