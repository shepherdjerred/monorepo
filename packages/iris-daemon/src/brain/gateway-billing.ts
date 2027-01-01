import { readdir, readFile } from "node:fs/promises";
import path from "node:path";
import type {
  BudgetLikeItem,
  IrisProviderLimits,
} from "@shepherdjerred/iris-protocol/provider-limits";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  evaluateProviderLimits,
  formatBlockedProviderMessage,
  resolveModelProvider,
} from "#src/brain/billing/provider-limits.ts";
import type { IrisDaemonConfig } from "#src/config/paths.ts";

const KeyRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  enabled: z.boolean().default(true),
  allowed_providers: z.array(z.string()).default([]),
});

const SpendRowSchema = z.object({
  caller: z.string(),
  provider: z.string(),
  billing_mode: z.string(),
  total_cost_usd: z.number(),
  total_input_tokens: z.number(),
  total_output_tokens: z.number(),
  request_count: z.number(),
});

const BudgetRowSchema = z.object({
  id: z.string(),
  virtual_key_id: z.string().nullable().optional(),
  provider: z.string().nullable().optional(),
  period: z.string(),
  soft_limit_usd: z.number().nullable().optional(),
  hard_limit_usd: z.number(),
  spent_usd: z.number(),
  remaining_usd: z.number(),
  utilization_ratio: z.number(),
  resets_at: z.string().nullable().optional(),
  soft_exceeded: z.boolean().default(false),
});

const QuotaWindowSchema = z.object({
  window_id: z.string(),
  used_percent: z.number(),
  resets_at: z.string().nullable().optional(),
});

const QuotaRowSchema = z.object({
  provider: z.string(),
  plan_tier: z.string().nullable().optional(),
  credits_balance: z.string().nullable().optional(),
  windows: z.array(QuotaWindowSchema).default([]),
});

const LocalMetaCostSchema = z.object({
  cumulativeCostUsd: z.number().nonnegative().default(0),
});

export type GatewayProviderSpend = {
  readonly provider: string;
  readonly costUsd: number;
  readonly requestCount: number;
};

export type SubscriptionQuotaItem = {
  readonly provider: string;
  readonly planTier: string | null;
  readonly windows: readonly {
    readonly windowId: string;
    readonly usedPercent: number;
    readonly resetsAt: string | null;
  }[];
};

export type IrisBillingSummary = {
  readonly source: "gateway" | "local";
  readonly billingMode: "api" | "subscription";
  readonly keyName: string;
  readonly keyEnabled: boolean;
  readonly allowedProviders: readonly string[];
  readonly gatewayUrl: string;
  readonly spend24hUsd: number;
  readonly spendMonthUsd: number;
  readonly localSessionsSpendUsd: number;
  readonly byProviderMonth: readonly GatewayProviderSpend[];
  readonly budgets: readonly BudgetLikeItem[];
  readonly providerLimits: IrisProviderLimits;
  readonly subscriptionQuotas: readonly SubscriptionQuotaItem[];
  readonly fetchedAt: string;
};

const CACHE_TTL_MS = 15_000;
let cachedSummary: {
  readonly expiresAt: number;
  readonly data: IrisBillingSummary;
} | null = null;

export function invalidateIrisBillingSummaryCache(): void {
  cachedSummary = null;
}

async function sumLocalSessionsSpend(chatsDir: string): Promise<number> {
  const dirs = [path.join(chatsDir, "home")];
  try {
    const topicsDir = path.join(chatsDir, "topics");
    const entries = await readdir(topicsDir, { withFileTypes: true });
    for (const entry of entries) {
      if (entry.isDirectory()) dirs.push(path.join(topicsDir, entry.name));
    }
  } catch {
    // topics dir may not exist yet
  }
  let total = 0;
  for (const dir of dirs) {
    try {
      const raw = await readFile(path.join(dir, "context.meta.json"), "utf8");
      const parsed = LocalMetaCostSchema.safeParse(JSON.parse(raw));
      if (parsed.success) total += parsed.data.cumulativeCostUsd;
    } catch {
      // missing or unreadable meta file
    }
  }
  return Number(total.toFixed(6));
}

async function fetchGatewayJson<T>(
  baseUrl: string,
  adminToken: string,
  endpoint: string,
  schema: z.ZodType<T>,
): Promise<T | null> {
  const url = `${baseUrl.replace(/\/+$/u, "")}${endpoint}`;
  const controller = new AbortController();
  const timer = setTimeout(() => {
    controller.abort();
  }, 4000);
  try {
    const res = await fetch(url, {
      headers: { Authorization: `Bearer ${adminToken}` },
      signal: controller.signal,
    });
    if (!res.ok) return null;
    const parsed = schema.safeParse(await res.json());
    return parsed.success ? parsed.data : null;
  } catch {
    return null;
  } finally {
    clearTimeout(timer);
  }
}

function summarizeIrisSpend(rows: readonly z.infer<typeof SpendRowSchema>[]): {
  readonly totalUsd: number;
  readonly byProvider: readonly GatewayProviderSpend[];
} {
  const byProv = new Map<string, { costUsd: number; requestCount: number }>();
  let totalUsd = 0;
  for (const row of rows) {
    if (row.caller !== "iris") continue;
    totalUsd += row.total_cost_usd;
    const prev = byProv.get(row.provider) ?? { costUsd: 0, requestCount: 0 };
    byProv.set(row.provider, {
      costUsd: prev.costUsd + row.total_cost_usd,
      requestCount: prev.requestCount + row.request_count,
    });
  }
  const byProvider = [...byProv.entries()]
    .map(([provider, v]) => ({
      provider,
      costUsd: Number(v.costUsd.toFixed(6)),
      requestCount: v.requestCount,
    }))
    .toSorted((a, b) => b.costUsd - a.costUsd);
  return { totalUsd: Number(totalUsd.toFixed(6)), byProvider };
}

function mapBudgets(
  rows: readonly z.infer<typeof BudgetRowSchema>[],
  scope: "iris_key" | "shared",
): BudgetLikeItem[] {
  return rows.map((row) => ({
    id: row.id,
    scope,
    provider: row.provider ?? null,
    period: row.period,
    softLimitUsd: row.soft_limit_usd ?? null,
    hardLimitUsd: row.hard_limit_usd,
    spentUsd: Number(row.spent_usd.toFixed(6)),
    remainingUsd: Number(Math.max(0, row.remaining_usd).toFixed(6)),
    utilizationRatio: row.utilization_ratio,
    resetsAt: row.resets_at ?? null,
    softExceeded: row.soft_exceeded,
  }));
}

function mapQuotas(
  rows: readonly z.infer<typeof QuotaRowSchema>[],
): SubscriptionQuotaItem[] {
  return rows.map((row) => ({
    provider: row.provider,
    planTier: row.plan_tier ?? null,
    windows: row.windows.map((w) => ({
      windowId: w.window_id,
      usedPercent: w.used_percent,
      resetsAt: w.resets_at ?? null,
    })),
  }));
}

type IrisKeyMeta = {
  readonly id: string | null;
  readonly name: string;
  readonly enabled: boolean;
  readonly allowedProviders: readonly string[];
};

function resolveIrisKeyMeta(
  keys: readonly z.infer<typeof KeyRowSchema>[] | null,
): IrisKeyMeta {
  const irisKey = keys?.find((k) => k.name === "iris");
  if (irisKey === undefined) {
    return { id: null, name: "iris", enabled: true, allowedProviders: [] };
  }
  return {
    id: irisKey.id,
    name: irisKey.name,
    enabled: irisKey.enabled,
    allowedProviders: irisKey.allowed_providers,
  };
}

async function fetchIrisKeyBudgets(
  url: string,
  token: string,
  keyId: string | null,
): Promise<readonly z.infer<typeof BudgetRowSchema>[]> {
  if (keyId === null) return [];
  return (
    (await fetchGatewayJson(
      url,
      token,
      `/admin/v1/budgets?key_id=${encodeURIComponent(keyId)}`,
      z.array(BudgetRowSchema),
    )) ?? []
  );
}

async function fetchLiveGatewayBilling(
  config: IrisDaemonConfig,
  localSpend: number,
  fetchedAt: string,
): Promise<IrisBillingSummary | null> {
  const monthStart = new Date();
  monthStart.setUTCDate(1);
  monthStart.setUTCHours(0, 0, 0, 0);
  const monthSince = encodeURIComponent(monthStart.toISOString());
  const url = config.llmGatewayUrl;
  const token = config.llmGatewayAdminToken;

  const [keys, spend24h, spendMonth, sharedBudgets, quotas] = await Promise.all(
    [
      fetchGatewayJson(url, token, "/admin/v1/keys", z.array(KeyRowSchema)),
      fetchGatewayJson(url, token, "/admin/v1/spend", z.array(SpendRowSchema)),
      fetchGatewayJson(
        url,
        token,
        `/admin/v1/spend?since=${monthSince}`,
        z.array(SpendRowSchema),
      ),
      fetchGatewayJson(
        url,
        token,
        "/admin/v1/shared-budgets",
        z.array(BudgetRowSchema),
      ),
      fetchGatewayJson(url, token, "/admin/v1/quotas", z.array(QuotaRowSchema)),
    ],
  );

  if (spend24h === null && spendMonth === null) return null;

  const keyMeta = resolveIrisKeyMeta(keys);
  const keyBudgets = await fetchIrisKeyBudgets(url, token, keyMeta.id);
  const day = summarizeIrisSpend(spend24h ?? []);
  const month = summarizeIrisSpend(spendMonth ?? []);
  const budgets = [
    ...mapBudgets(keyBudgets, "iris_key"),
    ...mapBudgets(sharedBudgets ?? [], "shared"),
  ];

  return {
    source: "gateway",
    billingMode: "api",
    keyName: keyMeta.name,
    keyEnabled: keyMeta.enabled,
    allowedProviders: keyMeta.allowedProviders,
    gatewayUrl: url,
    spend24hUsd: day.totalUsd,
    spendMonthUsd: month.totalUsd,
    localSessionsSpendUsd: localSpend,
    byProviderMonth: month.byProvider,
    budgets,
    providerLimits: evaluateProviderLimits({
      budgets,
      keyEnabled: keyMeta.enabled,
      allowedProviders: keyMeta.allowedProviders,
    }),
    subscriptionQuotas: mapQuotas(quotas ?? []),
    fetchedAt,
  };
}

export async function getIrisBillingSummary(
  config: IrisDaemonConfig,
): Promise<IrisBillingSummary> {
  const now = Date.now();
  if (cachedSummary !== null && now < cachedSummary.expiresAt) {
    return cachedSummary.data;
  }

  const localSpend = await sumLocalSessionsSpend(config.chatsDir);
  const fetchedAt = new Date(now).toISOString();
  const baseFallback: IrisBillingSummary = {
    source: "local",
    billingMode: "api",
    keyName: "iris",
    keyEnabled: true,
    allowedProviders: [],
    gatewayUrl: config.llmGatewayUrl,
    spend24hUsd: localSpend,
    spendMonthUsd: localSpend,
    localSessionsSpendUsd: localSpend,
    byProviderMonth: [],
    budgets: [],
    providerLimits: evaluateProviderLimits({ budgets: [] }),
    subscriptionQuotas: [],
    fetchedAt,
  };

  if (config.fixtureMode || config.llmGatewayAdminToken === "") {
    return baseFallback;
  }

  const live = await fetchLiveGatewayBilling(config, localSpend, fetchedAt);
  if (live === null) return baseFallback;
  cachedSummary = { expiresAt: now + CACHE_TTL_MS, data: live };
  return live;
}

export async function assertModelProviderAllowed(
  config: IrisDaemonConfig,
  modelId: string,
): Promise<void> {
  if (config.fixtureMode || config.llmGatewayAdminToken === "") return;
  const summary = await getIrisBillingSummary(config);
  if (summary.source !== "gateway") return;
  const provider = resolveModelProvider(modelId);
  const limit =
    provider === null
      ? summary.providerLimits.global
      : summary.providerLimits.byProvider[provider];
  if (limit.status !== "blocked") return;
  throw new TRPCError({
    code: "PRECONDITION_FAILED",
    message: formatBlockedProviderMessage(limit, summary.providerLimits),
  });
}
