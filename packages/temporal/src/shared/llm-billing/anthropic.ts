import { getPricing } from "@shepherdjerred/llm-models";
import type { TextPricing } from "@shepherdjerred/llm-models/pricing-schema";
import { z } from "zod";
import {
  accountInfo,
  accountKey,
  accountName,
  accountNames,
  addCost,
  DAY_SECONDS,
  getJson,
  listAccounts,
  nextCursor,
  UNATTRIBUTED_API_KEY,
  utcMidnightSeconds,
  utcMonthStartSeconds,
  type AccountTotals,
  type BilledAccountCost,
  type BilledKeyCostRow,
  type BilledKeyTokenRow,
  type BillingFetch,
} from "./shared.ts";

const ANTHROPIC_VERSION = "2023-06-01";

const AnthropicCostPageSchema = z
  .object({
    data: z.array(
      z
        .object({
          starting_at: z.string(),
          results: z.array(
            z
              .object({
                // Decimal string in the lowest currency unit (cents).
                amount: z.string(),
                currency: z.string(),
                workspace_id: z.string().nullable().optional(),
              })
              .loose(),
          ),
        })
        .loose(),
    ),
    has_more: z.boolean(),
    next_page: z.string().nullable().optional(),
  })
  .loose();

const AnthropicUsagePageSchema = z
  .object({
    data: z.array(
      z
        .object({
          starting_at: z.string(),
          results: z.array(
            z
              .object({
                api_key_id: z.string().nullable().optional(),
                workspace_id: z.string().nullable().optional(),
                model: z.string().nullable().optional(),
                service_tier: z.string().nullable().optional(),
                context_window: z.string().nullable().optional(),
                uncached_input_tokens: z
                  .number()
                  .int()
                  .nonnegative()
                  .optional(),
                cache_read_input_tokens: z
                  .number()
                  .int()
                  .nonnegative()
                  .optional(),
                output_tokens: z.number().int().nonnegative().optional(),
                cache_creation: z
                  .object({
                    ephemeral_5m_input_tokens: z
                      .number()
                      .int()
                      .nonnegative()
                      .optional(),
                    ephemeral_1h_input_tokens: z
                      .number()
                      .int()
                      .nonnegative()
                      .optional(),
                  })
                  .loose()
                  .nullish(),
              })
              .loose(),
          ),
        })
        .loose(),
    ),
    has_more: z.boolean(),
    next_page: z.string().nullable().optional(),
  })
  .loose();

function anthropicHeaders(adminKey: string): Record<string, string> {
  return { "x-api-key": adminKey, "anthropic-version": ANTHROPIC_VERSION };
}

function centsToUsd(amount: string): number {
  const cents = Number(amount);
  if (!Number.isFinite(cents)) {
    throw new TypeError(`Anthropic cost report returned a non-numeric amount`);
  }
  return cents / 100;
}

function tierMultiplierFor(pricing: TextPricing, serviceTier: string): number {
  if (serviceTier === "batch") {
    return pricing.serviceTierMultipliers?.batch ?? 0.5;
  }
  if (serviceTier === "priority") {
    return pricing.serviceTierMultipliers?.priority ?? 1;
  }
  return 1;
}

function longContextMultipliersFor(
  pricing: TextPricing,
  contextWindow: string,
): { readonly input: number; readonly output: number } {
  const surcharge = pricing.longContextSurcharge;
  if (contextWindow !== "200k-1M" || surcharge === undefined) {
    return { input: 1, output: 1 };
  }
  return {
    input: surcharge.inputMultiplier,
    output: surcharge.outputMultiplier,
  };
}

function anthropicUsageRowUsd(input: {
  readonly model: string;
  readonly serviceTier: string;
  readonly contextWindow: string;
  readonly uncachedInput: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly output: number;
}): number {
  const pricing = getPricing(input.model);
  if (pricing?.modality !== "text") {
    return 0;
  }
  const tierMultiplier = tierMultiplierFor(pricing, input.serviceTier);
  const ctxMult = longContextMultipliersFor(pricing, input.contextWindow);
  const cacheReadRate =
    pricing.cacheRead ?? pricing.cachedInput ?? pricing.input;
  const cache5mRate =
    pricing.cacheWriteByTtl?.["5m"] ?? pricing.cacheWrite ?? pricing.input;
  const cache1hRate =
    pricing.cacheWriteByTtl?.["1h"] ?? pricing.cacheWrite ?? pricing.input;
  const inputCost =
    input.uncachedInput * pricing.input +
    input.cacheRead * cacheReadRate +
    input.cacheWrite5m * cache5mRate +
    input.cacheWrite1h * cache1hRate;
  const tokenCost =
    inputCost * ctxMult.input + input.output * pricing.output * ctxMult.output;
  return (tokenCost / 1_000_000) * tierMultiplier;
}

async function anthropicCostRows(input: {
  readonly adminKey: string;
  readonly startDate: Date;
  readonly tomorrow: Date;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<
  { startingAt: string; workspaceId: string | null; amount: string }[]
> {
  const rows: {
    startingAt: string;
    workspaceId: string | null;
    amount: string;
  }[] = [];
  let page: string | undefined;
  do {
    const url = new URL(
      "https://api.anthropic.com/v1/organizations/cost_report",
    );
    url.searchParams.set("starting_at", input.startDate.toISOString());
    // The cost report only buckets by day, so the window ends at the next UTC
    // midnight to include today's partial bucket.
    url.searchParams.set("ending_at", input.tomorrow.toISOString());
    url.searchParams.append("group_by[]", "workspace_id");
    if (page !== undefined) url.searchParams.set("page", page);
    const parsed = AnthropicCostPageSchema.parse(
      await getJson({
        url,
        headers: anthropicHeaders(input.adminKey),
        fetcher: input.fetcher,
        cancellationSignal: input.cancellationSignal,
        provider: "Anthropic",
      }),
    );
    rows.push(
      ...parsed.data.flatMap((bucket) =>
        bucket.results.map((result) => ({
          startingAt: bucket.starting_at,
          workspaceId: result.workspace_id ?? null,
          amount: result.amount,
        })),
      ),
    );
    page = nextCursor("Anthropic", parsed.has_more, parsed.next_page);
  } while (page !== undefined);
  return rows;
}

type RawAnthropicUsageRow = {
  readonly startingAt: string;
  readonly apiKeyId: string | null;
  readonly workspaceId: string | null;
  readonly model: string;
  readonly serviceTier: string;
  readonly contextWindow: string;
  readonly uncachedInput: number;
  readonly cacheRead: number;
  readonly cacheWrite5m: number;
  readonly cacheWrite1h: number;
  readonly output: number;
};

async function anthropicUsageRows(input: {
  readonly adminKey: string;
  readonly weekStart: Date;
  readonly tomorrow: Date;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<RawAnthropicUsageRow[]> {
  const rows: RawAnthropicUsageRow[] = [];
  let page: string | undefined;
  do {
    const url = new URL(
      "https://api.anthropic.com/v1/organizations/usage_report/messages",
    );
    url.searchParams.set("starting_at", input.weekStart.toISOString());
    url.searchParams.set("ending_at", input.tomorrow.toISOString());
    url.searchParams.set("bucket_width", "1d");
    for (const group of [
      "api_key_id",
      "workspace_id",
      "model",
      "service_tier",
      "context_window",
    ]) {
      url.searchParams.append("group_by[]", group);
    }
    if (page !== undefined) url.searchParams.set("page", page);
    const parsed = AnthropicUsagePageSchema.parse(
      await getJson({
        url,
        headers: anthropicHeaders(input.adminKey),
        fetcher: input.fetcher,
        cancellationSignal: input.cancellationSignal,
        provider: "Anthropic",
      }),
    );
    for (const bucket of parsed.data) {
      for (const result of bucket.results) {
        const uncachedInput = result.uncached_input_tokens ?? 0;
        const cacheRead = result.cache_read_input_tokens ?? 0;
        const cacheWrite5m =
          result.cache_creation?.ephemeral_5m_input_tokens ?? 0;
        const cacheWrite1h =
          result.cache_creation?.ephemeral_1h_input_tokens ?? 0;
        const output = result.output_tokens ?? 0;
        if (
          uncachedInput + cacheRead + cacheWrite5m + cacheWrite1h + output ===
          0
        ) {
          continue;
        }
        rows.push({
          startingAt: bucket.starting_at,
          apiKeyId: result.api_key_id ?? null,
          workspaceId: result.workspace_id ?? null,
          model: result.model ?? "unknown",
          serviceTier: result.service_tier ?? "standard",
          contextWindow: result.context_window ?? "0-200k",
          uncachedInput,
          cacheRead,
          cacheWrite5m,
          cacheWrite1h,
          output,
        });
      }
    }
    page = nextCursor("Anthropic", parsed.has_more, parsed.next_page);
  } while (page !== undefined);
  return rows;
}

function apiKeyName(
  names: ReadonlyMap<string, string>,
  id: string | null,
): string {
  return id === null ? UNATTRIBUTED_API_KEY : (names.get(id) ?? id);
}

function accumulateKeyUsage(input: {
  readonly usageRows: readonly RawAnthropicUsageRow[];
  readonly workspaceNames: ReadonlyMap<string, string>;
  readonly keyNames: ReadonlyMap<string, string>;
  readonly today: number;
}): {
  readonly keyCosts: BilledKeyCostRow[];
  readonly keyTokens: BilledKeyTokenRow[];
} {
  const keyCostsBySeries = new Map<
    string,
    {
      account: string;
      apiKey: string;
      model: string;
      serviceTier: string;
      contextWindow: string;
      todayUsd: number;
      trailingSevenDaysUsd: number;
    }
  >();
  const keyTokensBySeries = new Map<string, BilledKeyTokenRow>();

  for (const row of input.usageRows) {
    const startSec = Math.floor(Date.parse(row.startingAt) / 1000);
    const isToday = startSec >= input.today;
    const account = accountName(input.workspaceNames, row.workspaceId);
    const apiKey = apiKeyName(input.keyNames, row.apiKeyId);
    const usd = anthropicUsageRowUsd(row);
    const costKey = JSON.stringify([
      account,
      apiKey,
      row.model,
      row.serviceTier,
      row.contextWindow,
    ]);
    const existingCost = keyCostsBySeries.get(costKey) ?? {
      account,
      apiKey,
      model: row.model,
      serviceTier: row.serviceTier,
      contextWindow: row.contextWindow,
      todayUsd: 0,
      trailingSevenDaysUsd: 0,
    };
    existingCost.trailingSevenDaysUsd += usd;
    if (isToday) existingCost.todayUsd += usd;
    keyCostsBySeries.set(costKey, existingCost);

    if (!isToday) continue;
    const tokenPairs = [
      ["input", row.uncachedInput],
      ["cache_read", row.cacheRead],
      ["cache_write_5m", row.cacheWrite5m],
      ["cache_write_1h", row.cacheWrite1h],
      ["output", row.output],
    ] as const;
    for (const [type, count] of tokenPairs) {
      if (count === 0) continue;
      const tokKey = JSON.stringify([
        account,
        apiKey,
        row.model,
        row.serviceTier,
        row.contextWindow,
        type,
      ]);
      const existingTok = keyTokensBySeries.get(tokKey);
      keyTokensBySeries.set(tokKey, {
        provider: "anthropic",
        account,
        apiKey,
        model: row.model,
        serviceTier: row.serviceTier,
        contextWindow: row.contextWindow,
        type,
        tokens: (existingTok?.tokens ?? 0) + count,
      });
    }
  }

  return {
    keyCosts: [...keyCostsBySeries.values()].map((entry) => ({
      provider: "anthropic",
      ...entry,
    })),
    keyTokens: [...keyTokensBySeries.values()],
  };
}

export async function fetchAnthropicBilling(input: {
  readonly adminKey: string;
  readonly now: Date;
  readonly fetcher?: BillingFetch;
  readonly cancellationSignal?: AbortSignal;
}): Promise<{
  costs: BilledAccountCost[];
  keyCosts: BilledKeyCostRow[];
  keyTokens: BilledKeyTokenRow[];
}> {
  const fetcher = input.fetcher ?? fetch;
  const today = utcMidnightSeconds(input.now);
  const weekStart = today - 6 * DAY_SECONDS;
  const monthStart = utcMonthStartSeconds(input.now);
  const costStartDate = new Date(Math.min(weekStart, monthStart) * 1000);
  const weekStartDate = new Date(weekStart * 1000);
  const tomorrow = new Date((today + DAY_SECONDS) * 1000);
  const common = {
    adminKey: input.adminKey,
    fetcher,
    cancellationSignal: input.cancellationSignal,
  };
  const headers = anthropicHeaders(input.adminKey);
  const [workspaces, keyNames, costRows, usageRows] = await Promise.all([
    listAccounts({
      url: "https://api.anthropic.com/v1/organizations/workspaces",
      cursorParam: "after_id",
      headers,
      provider: "Anthropic",
      fetcher,
      cancellationSignal: input.cancellationSignal,
    }),
    accountNames({
      url: "https://api.anthropic.com/v1/organizations/api_keys",
      cursorParam: "after_id",
      headers,
      provider: "Anthropic",
      fetcher,
      cancellationSignal: input.cancellationSignal,
      includeArchived: false,
    }),
    anthropicCostRows({ ...common, startDate: costStartDate, tomorrow }),
    anthropicUsageRows({ ...common, weekStart: weekStartDate, tomorrow }),
  ]);

  const byWorkspaceId: AccountTotals = new Map();
  for (const row of costRows) {
    const startSec = Math.floor(Date.parse(row.startingAt) / 1000);
    addCost(
      byWorkspaceId,
      accountKey(row.workspaceId),
      centsToUsd(row.amount),
      {
        isToday: startSec >= today,
        isWeek: startSec >= weekStart,
        isMtd: startSec >= monthStart,
      },
    );
  }

  const workspaceNames = new Map(
    [...workspaces].map(([id, workspace]) => [id, workspace.name]),
  );
  const { keyCosts, keyTokens } = accumulateKeyUsage({
    usageRows,
    workspaceNames,
    keyNames,
    today,
  });

  return {
    costs: [...byWorkspaceId].map(([key, totals]) => {
      const info = accountInfo(
        workspaces,
        key === accountKey(null) ? null : key,
      );
      return {
        provider: "anthropic",
        accountId: info.accountId,
        account: info.account,
        archived: info.archived,
        todayUsd: totals.today,
        trailingSevenDaysUsd: totals.week,
        monthToDateUsd: totals.mtd,
      };
    }),
    keyCosts,
    keyTokens,
  };
}
