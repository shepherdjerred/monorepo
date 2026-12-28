/**
 * Billed LLM spend, read from each provider's own cost report.
 *
 * This is the other half of cost accounting. The runtime prices every call from
 * the catalog as it happens, which is attributed and immediate but only as
 * right as the catalog and blind to anything that never passes through it —
 * the Codex runner, voice, and external API keys. The
 * provider's cost report is what was actually charged, including every discount
 * the catalog cannot know about, of which OpenAI's data-sharing complimentary
 * tokens are the large one.
 *
 * Google is absent on purpose: Cloud Billing has no API for spend to date, only
 * a daily export to BigQuery, which is a separate piece of work.
 */
import { z } from "zod";
import {
  accountCosts,
  accountKey,
  accountName,
  addCost,
  dailyCosts,
  DAY_SECONDS,
  getJson,
  listAccounts,
  nextCursor,
  utcMidnightSeconds,
  utcMonthStartSeconds,
  type AccountEntry,
  type AccountTotals,
  type BilledAccountCost,
  type BilledDailyCost,
  type BilledInputSplitRow,
  type BilledTokenRow,
  type BillingFetch,
} from "./shared.ts";

// ---------------------------------------------------------------- OpenAI ----

function createOpenAiPageSchema<RESULT extends z.ZodType>(result: RESULT) {
  return z
    .object({
      data: z.array(
        z
          .object({
            start_time: z.number().int().nonnegative(),
            results: z.array(result),
          })
          .loose(),
      ),
      has_more: z.boolean(),
      next_page: z.string().min(1).nullable(),
    })
    .loose();
}

const OpenAiCostResultSchema = z
  .object({
    amount: z.object({ value: z.number(), currency: z.string() }),
    project_id: z.string().min(1).nullable(),
  })
  .loose();

/** OpenAI may leave out each of these. That is not the same as 0. */
const InputSplitShape = {
  input_cached_tokens: z.number().int().nonnegative().nullish(),
  input_cache_write_tokens: z.number().int().nonnegative().nullish(),
  input_cache_write_12h_tokens: z.number().int().nonnegative().nullish(),
};
type InputSplit = z.infer<z.ZodObject<typeof InputSplitShape>>;

const OpenAiCompletionResultSchema = z
  .object({
    project_id: z.string().min(1).nullable(),
    model: z.string().min(1),
    service_tier: z.string().min(1),
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative(),
    ...InputSplitShape,
  })
  .loose();

const OpenAiDecisionResultSchema = z
  .object({
    project_id: z.string().min(1).nullable(),
    model: z.string().min(1),
    service_tier: z.string().min(1).nullish(),
    input_tokens: z.number().int().nonnegative(),
    output_tokens: z.number().int().nonnegative().nullish(),
    ...InputSplitShape,
  })
  .loose();

export type OpenAiBillingPath =
  | "costs"
  | "usage/completions"
  | "usage/decisions";

/** Pure billing endpoint metadata; constructing a reviewed query performs no request. */
export function openAiBillingUrl(
  path: OpenAiBillingPath,
  params: Record<string, string | readonly string[]>,
  cursor?: string,
): URL {
  const url = new URL(`https://api.openai.com/v1/organization/${path}`);
  for (const [name, value] of Object.entries(params)) {
    if (typeof value === "string") url.searchParams.set(name, value);
    else for (const item of value) url.searchParams.append(name, item);
  }
  if (cursor !== undefined) url.searchParams.set("page", cursor);
  return url;
}

async function openAiPages<RESULT extends z.ZodType>(input: {
  readonly path: OpenAiBillingPath;
  readonly params: Record<string, string | readonly string[]>;
  readonly schema: RESULT;
  readonly adminKey: string;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<{ startTime: number; result: z.infer<RESULT> }[]> {
  const rows: { startTime: number; result: z.infer<RESULT> }[] = [];
  const PageSchema = createOpenAiPageSchema(input.schema);
  let cursor: string | undefined;
  do {
    const page = PageSchema.parse(
      await getJson({
        url: openAiBillingUrl(input.path, input.params, cursor),
        headers: { authorization: `Bearer ${input.adminKey}` },
        fetcher: input.fetcher,
        cancellationSignal: input.cancellationSignal,
        provider: "OpenAI",
      }),
    );
    rows.push(
      ...page.data.flatMap((bucket) =>
        bucket.results.map((result) => ({
          startTime: bucket.start_time,
          result,
        })),
      ),
    );
    cursor = nextCursor("OpenAI", page.has_more, page.next_page);
  } while (cursor !== undefined);
  return rows;
}

function openAiProjects(input: {
  readonly adminKey: string;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
  readonly includeArchived?: boolean | undefined;
}): Promise<ReadonlyMap<string, AccountEntry>> {
  return listAccounts({
    url: "https://api.openai.com/v1/organization/projects",
    cursorParam: "after",
    headers: { authorization: `Bearer ${input.adminKey}` },
    provider: "OpenAI",
    fetcher: input.fetcher,
    cancellationSignal: input.cancellationSignal,
    includeArchived: input.includeArchived ?? true,
  });
}

export type OpenAiProjectCap = {
  readonly projectId: string;
  readonly account: string;
  readonly capUsd: number;
};

const ProjectSpendLimitSchema = z.object({
  threshold_amount: z.number().int().nonnegative(),
  currency: z.literal("USD"),
  interval: z.literal("month"),
});

const PROJECT_CAP_CONCURRENCY = 6;

async function fetchSingleOpenAiProjectCap(input: {
  readonly id: string;
  readonly account: string;
  readonly adminKey: string;
  readonly fetcher: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<OpenAiProjectCap | null> {
  const timeout = AbortSignal.timeout(10_000);
  const response = await input.fetcher(
    new URL(
      `https://api.openai.com/v1/organization/projects/${encodeURIComponent(input.id)}/spend_limit`,
    ),
    {
      headers: { authorization: `Bearer ${input.adminKey}` },
      signal:
        input.cancellationSignal === undefined
          ? timeout
          : AbortSignal.any([input.cancellationSignal, timeout]),
    },
  );
  if (response.status === 404) return null;
  if (!response.ok) {
    throw new Error(
      `OpenAI project cap request returned HTTP ${String(response.status)}`,
    );
  }
  const data = ProjectSpendLimitSchema.parse(await response.json());
  return {
    projectId: input.id,
    account: input.account,
    capUsd: data.threshold_amount / 100,
  };
}

export async function fetchOpenAiProjectCaps(input: {
  readonly adminKey: string;
  readonly fetcher?: BillingFetch;
  readonly cancellationSignal: AbortSignal | undefined;
}): Promise<readonly OpenAiProjectCap[]> {
  const fetcher = input.fetcher ?? fetch;
  const listed = await openAiProjects({
    ...input,
    fetcher,
    includeArchived: false,
  });
  const projects = [...listed.values()].filter((project) => !project.archived);
  const caps: OpenAiProjectCap[] = [];
  for (
    let start = 0;
    start < projects.length;
    start += PROJECT_CAP_CONCURRENCY
  ) {
    const batch = projects.slice(start, start + PROJECT_CAP_CONCURRENCY);
    const resolved = await Promise.all(
      batch.map((project) =>
        fetchSingleOpenAiProjectCap({
          id: project.id,
          account: project.name,
          adminKey: input.adminKey,
          fetcher,
          cancellationSignal: input.cancellationSignal,
        }),
      ),
    );
    for (const entry of resolved) {
      if (entry !== null) caps.push(entry);
    }
  }
  return caps;
}

function addUsageRow(
  bySeries: Map<string, BilledTokenRow>,
  names: ReadonlyMap<string, string>,
  result: {
    readonly project_id: string | null;
    readonly model: string;
    readonly service_tier?: string | null | undefined;
    readonly input_tokens: number;
    readonly output_tokens?: number | null | undefined;
  },
): void {
  const account = accountName(names, result.project_id);
  const serviceTier = result.service_tier ?? "default";
  for (const [type, count] of [
    ["input", result.input_tokens],
    ["output", result.output_tokens ?? 0],
  ] as const) {
    const key = JSON.stringify([account, result.model, serviceTier, type]);
    const existing = bySeries.get(key);
    bySeries.set(key, {
      provider: "openai",
      account,
      model: result.model,
      serviceTier,
      type,
      tokens: (existing?.tokens ?? 0) + count,
    });
  }
}

type SplitUsage = InputSplit & {
  readonly project_id: string | null;
  readonly model: string;
  readonly service_tier?: string | null | undefined;
};

/** Leaves a series out when any of its rows lacks the number: a partial sum would look complete. */
function inputSplitRows(
  source: BilledInputSplitRow["source"],
  names: ReadonlyMap<string, string>,
  rows: readonly { readonly result: SplitUsage }[],
): BilledInputSplitRow[] {
  const bySeries = new Map<string, BilledInputSplitRow | null>();
  for (const { result } of rows) {
    const account = accountName(names, result.project_id);
    const serviceTier = result.service_tier ?? "default";
    for (const [type, count] of [
      ["cached", result.input_cached_tokens],
      ["cache_write", result.input_cache_write_tokens],
      ["cache_write_12h", result.input_cache_write_12h_tokens],
    ] as const) {
      const key = JSON.stringify([account, result.model, serviceTier, type]);
      const existing = bySeries.get(key);
      bySeries.set(
        key,
        existing === null || count === null || count === undefined
          ? null
          : {
              provider: "openai",
              account,
              model: result.model,
              serviceTier,
              source,
              type,
              tokens: (existing?.tokens ?? 0) + count,
            },
      );
    }
  }
  return [...bySeries.values()].filter((row) => row !== null);
}

export async function fetchOpenAiBilling(input: {
  readonly adminKey: string;
  readonly now: Date;
  readonly lookbackDays?: number;
  readonly fetcher?: BillingFetch;
  readonly cancellationSignal?: AbortSignal;
}): Promise<{
  costs: BilledAccountCost[];
  daily: BilledDailyCost[];
  tokens: BilledTokenRow[];
  inputSplit: BilledInputSplitRow[];
}> {
  const fetcher = input.fetcher ?? fetch;
  const today = utcMidnightSeconds(input.now);
  const weekStart = today - 6 * DAY_SECONDS;
  const monthStart = utcMonthStartSeconds(input.now);
  const costWindowStart = Math.min(
    weekStart,
    monthStart,
    today - (input.lookbackDays ?? 0) * DAY_SECONDS,
  );
  const end = Math.floor(input.now.getTime() / 1000);
  const common = {
    adminKey: input.adminKey,
    fetcher,
    cancellationSignal: input.cancellationSignal,
  };
  const usageParams = {
    start_time: String(today),
    end_time: String(end),
    bucket_width: "1d",
    limit: "1",
    group_by: ["project_id", "model", "service_tier"],
  };
  const [projects, costRows, completionUsageRows, decisionUsageRows] =
    await Promise.all([
      openAiProjects(common),
      openAiPages({
        ...common,
        path: "costs",
        params: {
          start_time: String(costWindowStart),
          end_time: String(end),
          bucket_width: "1d",
          limit: "31",
          group_by: ["project_id"],
        },
        schema: OpenAiCostResultSchema,
      }),
      openAiPages({
        ...common,
        path: "usage/completions",
        params: usageParams,
        schema: OpenAiCompletionResultSchema,
      }),
      openAiPages({
        ...common,
        path: "usage/decisions",
        params: usageParams,
        schema: OpenAiDecisionResultSchema,
      }),
    ]);

  const byAccountId: AccountTotals = new Map();
  for (const { startTime, result } of costRows) {
    addCost(byAccountId, accountKey(result.project_id), result.amount.value, {
      isToday: startTime >= today,
      isWeek: startTime >= weekStart,
      isMtd: startTime >= monthStart,
    });
  }

  const names = new Map(
    [...projects].map(([id, project]) => [id, project.name]),
  );
  const tokensBySeries = new Map<string, BilledTokenRow>();
  for (const { result } of [...completionUsageRows, ...decisionUsageRows]) {
    addUsageRow(tokensBySeries, names, result);
  }

  return {
    daily: dailyCosts(
      projects,
      costRows.map(({ startTime, result }) => ({
        start: startTime,
        accountId: result.project_id,
        usd: result.amount.value,
      })),
    ),
    costs: accountCosts("openai", projects, byAccountId),
    tokens: [...tokensBySeries.values()],
    inputSplit: [
      ...inputSplitRows("completions", names, completionUsageRows),
      ...inputSplitRows("decisions", names, decisionUsageRows),
    ],
  };
}
