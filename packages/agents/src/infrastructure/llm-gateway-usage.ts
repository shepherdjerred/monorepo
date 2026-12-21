import { z } from "zod";
import {
  AgentUsageSummarySchema,
  type AgentRecord,
  type AgentUsageSummary,
} from "#shared/contract.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";

export const DEFAULT_USAGE_CACHE_TTL_MS = 15_000;
export const DEFAULT_USAGE_TIMEOUT_MS = 2000;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const nonNegInt = z.coerce.number().int().nonnegative();
const nonNegNum = z.coerce.number().nonnegative();
const nullableOptionalText = z.string().nullable().optional();

const GatewaySessionUsageRowSchema = z.object({
  launch_id: nullableOptionalText,
  session_id: nullableOptionalText,
  agent_key: nullableOptionalText,
  host: nullableOptionalText,
  hc_terminal: nullableOptionalText,
  provider: nullableOptionalText,
  latest_model: nullableOptionalText,
  model: nullableOptionalText,
  billing_mode: nullableOptionalText,
  providers: z.array(z.string()).optional(),
  models: z.array(z.string()).optional(),
  turn_count: nonNegInt.optional(),
  turns: nonNegInt.optional(),
  request_count: nonNegInt.optional(),
  input_tokens: nonNegInt.optional(),
  total_input_tokens: nonNegInt.optional(),
  cached_input_tokens: nonNegInt.optional(),
  total_cached_input_tokens: nonNegInt.optional(),
  cache_read_tokens: nonNegInt.optional(),
  total_cache_read_tokens: nonNegInt.optional(),
  cache_write_tokens: nonNegInt.optional(),
  total_cache_write_tokens: nonNegInt.optional(),
  output_tokens: nonNegInt.optional(),
  total_output_tokens: nonNegInt.optional(),
  reasoning_tokens: nonNegInt.optional(),
  total_reasoning_tokens: nonNegInt.optional(),
  total_tokens: nonNegInt.optional(),
  cost_usd: nonNegNum.optional(),
  total_cost_usd: nonNegNum.optional(),
  last_turn_at: z.iso.datetime({ offset: true }).nullable().optional(),
  last_seen_at: z.iso.datetime({ offset: true }).nullable().optional(),
  last_activity_at: z.iso.datetime({ offset: true }).nullable().optional(),
});
type RawGatewayUsageRow = z.infer<typeof GatewaySessionUsageRowSchema>;

const GatewaySessionUsageResponseSchema = z.union([
  z.array(GatewaySessionUsageRowSchema),
  z.object({ sessions: z.array(GatewaySessionUsageRowSchema) }),
]);

export type NormalizedGatewayUsageRow = {
  readonly launchId: string | null;
  readonly sessionId: string | null;
  readonly agentKey: string | null;
  readonly host: string | null;
  readonly hcTerminal: string | null;
  readonly summary: AgentUsageSummary;
};

export type LlmGatewayUsageClientOptions = {
  readonly adminUrl?: string | undefined;
  readonly adminToken?: string | undefined;
  readonly cacheTtlMs?: number | undefined;
  readonly timeoutMs?: number | undefined;
  readonly fetch?: FetchLike | undefined;
  readonly now?: (() => number) | undefined;
};

export type LlmGatewayUsageClient = {
  readonly resolveUsageForAgents: (
    agents: readonly AgentRecord[],
  ) => Promise<Record<string, AgentUsageSummary>>;
  readonly clearCache: () => void;
};

function nonEmpty(value: string | null | undefined): string | null {
  if (value === null || value === undefined) return null;
  const trimmed = value.trim();
  return trimmed.length === 0 ? null : trimmed;
}

function collectStrings(
  single: string | null | undefined,
  many: readonly string[] | undefined,
): string[] {
  const seen = new Set<string>();
  const singleTrimmed = nonEmpty(single);
  if (singleTrimmed !== null) seen.add(singleTrimmed);
  for (const item of many ?? []) {
    const trimmed = nonEmpty(item);
    if (trimmed !== null) seen.add(trimmed);
  }
  return [...seen].toSorted((a, b) => a.localeCompare(b));
}

function extractTokenCounts(raw: RawGatewayUsageRow) {
  const inputTokens = raw.input_tokens ?? raw.total_input_tokens ?? 0;
  const cachedInputTokens =
    raw.cached_input_tokens ?? raw.total_cached_input_tokens ?? 0;
  const cacheReadTokens =
    raw.cache_read_tokens ?? raw.total_cache_read_tokens ?? 0;
  const cacheWriteTokens =
    raw.cache_write_tokens ?? raw.total_cache_write_tokens ?? 0;
  const outputTokens = raw.output_tokens ?? raw.total_output_tokens ?? 0;
  const reasoningTokens =
    raw.reasoning_tokens ?? raw.total_reasoning_tokens ?? 0;
  const totalTokens =
    raw.total_tokens ??
    inputTokens + cacheReadTokens + cacheWriteTokens + outputTokens;
  return {
    inputTokens,
    cachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
  };
}

function normalizeRow(raw: RawGatewayUsageRow): NormalizedGatewayUsageRow {
  const providers = collectStrings(raw.provider, raw.providers);
  const models = collectStrings(raw.latest_model ?? raw.model, raw.models);
  return {
    launchId: nonEmpty(raw.launch_id),
    sessionId: nonEmpty(raw.session_id),
    agentKey: nonEmpty(raw.agent_key),
    host: nonEmpty(raw.host),
    hcTerminal: nonEmpty(raw.hc_terminal),
    summary: AgentUsageSummarySchema.parse({
      turns: raw.turn_count ?? raw.turns ?? raw.request_count ?? 0,
      ...extractTokenCounts(raw),
      costUsd: raw.cost_usd ?? raw.total_cost_usd ?? 0,
      lastSeenAt:
        raw.last_turn_at ?? raw.last_seen_at ?? raw.last_activity_at ?? null,
      billingMode: nonEmpty(raw.billing_mode),
      providers,
      models,
    }),
  };
}

function maxTimestamp(
  left: string | null,
  right: string | null,
): string | null {
  if (left === null) return right;
  if (right === null) return left;
  const leftMs = Date.parse(left);
  const rightMs = Date.parse(right);
  if (Number.isNaN(leftMs)) return right;
  if (Number.isNaN(rightMs)) return left;
  return rightMs > leftMs ? right : left;
}

/** Sums zero or more usage summaries into one aggregate summary (or null if empty). */
export function sumUsageSummaries(
  summaries: readonly AgentUsageSummary[],
): AgentUsageSummary | null {
  if (summaries.length === 0) return null;
  let turns = 0;
  let inputTokens = 0;
  let cachedInputTokens = 0;
  let cacheReadTokens = 0;
  let cacheWriteTokens = 0;
  let outputTokens = 0;
  let reasoningTokens = 0;
  let totalTokens = 0;
  let costUsd = 0;
  let lastSeenAt: string | null = null;
  const billingModes = new Set<string>();
  const providers = new Set<string>();
  const models = new Set<string>();

  for (const item of summaries) {
    turns += item.turns;
    inputTokens += item.inputTokens;
    cachedInputTokens += item.cachedInputTokens;
    cacheReadTokens += item.cacheReadTokens;
    cacheWriteTokens += item.cacheWriteTokens;
    outputTokens += item.outputTokens;
    reasoningTokens += item.reasoningTokens;
    totalTokens += item.totalTokens;
    costUsd += item.costUsd;
    lastSeenAt = maxTimestamp(lastSeenAt, item.lastSeenAt);
    const mode = nonEmpty(item.billingMode);
    if (mode !== null) billingModes.add(mode);
    for (const provider of item.providers) providers.add(provider);
    for (const model of item.models) models.add(model);
  }

  const billingMode =
    billingModes.size === 0
      ? null
      : billingModes.size === 1
        ? ([...billingModes][0] ?? null)
        : "mixed";
  const sortedProviders = [...providers].toSorted((a, b) => a.localeCompare(b));
  const sortedModels = [...models].toSorted((a, b) => a.localeCompare(b));

  return {
    turns,
    inputTokens,
    cachedInputTokens,
    cacheReadTokens,
    cacheWriteTokens,
    outputTokens,
    reasoningTokens,
    totalTokens,
    costUsd,
    lastSeenAt,
    billingMode,
    providers: sortedProviders,
    models: sortedModels,
  };
}

function conflicts(actual: string | null, expected: string | null): boolean {
  return actual !== null && expected !== null && actual !== expected;
}

function hasNoIdentityConflict(
  agent: AgentRecord,
  row: NormalizedGatewayUsageRow,
): boolean {
  if (conflicts(row.launchId, nonEmpty(agent.launchId))) return false;
  if (conflicts(row.sessionId, nonEmpty(agent.sessionId))) return false;
  return row.agentKey === null || row.agentKey === agent.key;
}

function collectUnclaimedMatches(
  agent: AgentRecord,
  rows: readonly NormalizedGatewayUsageRow[],
  claimed: ReadonlySet<number>,
  matches: (agent: AgentRecord, row: NormalizedGatewayUsageRow) => boolean,
): { readonly indices: number[]; readonly summaries: AgentUsageSummary[] } {
  const indices: number[] = [];
  const summaries: AgentUsageSummary[] = [];
  for (let index = 0; index < rows.length; index += 1) {
    const row = rows[index];
    if (row === undefined || claimed.has(index) || !matches(agent, row)) {
      continue;
    }
    indices.push(index);
    summaries.push(row.summary);
  }
  return { indices, summaries };
}

function applyMatchPass(params: {
  readonly agents: readonly AgentRecord[];
  readonly rows: readonly NormalizedGatewayUsageRow[];
  readonly resolved: Set<string>;
  readonly claimed: Set<number>;
  readonly out: Record<string, AgentUsageSummary>;
  readonly matches: (
    agent: AgentRecord,
    row: NormalizedGatewayUsageRow,
  ) => boolean;
}): void {
  const { agents, rows, resolved, claimed, out, matches } = params;
  for (const agent of agents) {
    if (resolved.has(agent.key)) continue;
    const { indices, summaries } = collectUnclaimedMatches(
      agent,
      rows,
      claimed,
      matches,
    );
    const aggregated = sumUsageSummaries(summaries);
    if (aggregated === null) continue;
    out[agent.key] = aggregated;
    resolved.add(agent.key);
    for (const index of indices) claimed.add(index);
  }
}

/**
 * Joins gateway session usage rows to agents in priority order:
 * (1) launchId, (2) sessionId, (3) agent.key,
 * (4) (machineId || hostname) + hcTerminal (live agents only).
 */
export function joinUsageRowsToAgents(
  agents: readonly AgentRecord[],
  rows: readonly NormalizedGatewayUsageRow[],
): Record<string, AgentUsageSummary> {
  const out: Record<string, AgentUsageSummary> = {};
  if (agents.length === 0 || rows.length === 0) return out;
  const resolved = new Set<string>();
  const claimed = new Set<number>();

  applyMatchPass({
    agents,
    rows,
    resolved,
    claimed,
    out,
    matches: (agent, row) => {
      const launchId = nonEmpty(agent.launchId);
      return launchId !== null && row.launchId === launchId;
    },
  });
  applyMatchPass({
    agents,
    rows,
    resolved,
    claimed,
    out,
    matches: (agent, row) => {
      const sessionId = nonEmpty(agent.sessionId);
      return sessionId !== null && row.sessionId === sessionId;
    },
  });
  applyMatchPass({
    agents,
    rows,
    resolved,
    claimed,
    out,
    matches: (agent, row) => row.agentKey === agent.key,
  });
  applyMatchPass({
    agents,
    rows,
    resolved,
    claimed,
    out,
    matches: (agent, row) => {
      if (!isLiveAgentStatus(agent.status)) return false;
      const host = nonEmpty(agent.machineId) ?? nonEmpty(agent.hostname);
      const terminal = nonEmpty(agent.hcTerminal);
      return (
        host !== null &&
        terminal !== null &&
        row.host === host &&
        row.hcTerminal === terminal &&
        hasNoIdentityConflict(agent, row)
      );
    },
  });

  return out;
}

export function createNoopUsageClient(): LlmGatewayUsageClient {
  return {
    resolveUsageForAgents: () => Promise.resolve({}),
    clearCache: () => {
      // No cache in noop client.
    },
  };
}

export function createLlmGatewayUsageClient(
  options: LlmGatewayUsageClientOptions,
): LlmGatewayUsageClient {
  const adminUrl = nonEmpty(options.adminUrl);
  if (adminUrl === null) return createNoopUsageClient();

  const endpoint = `${adminUrl.replace(/\/+$/u, "")}/admin/v1/usage/sessions`;
  const adminToken = nonEmpty(options.adminToken);
  const cacheTtlMs = options.cacheTtlMs ?? DEFAULT_USAGE_CACHE_TTL_MS;
  const timeoutMs = options.timeoutMs ?? DEFAULT_USAGE_TIMEOUT_MS;
  const doFetch: FetchLike =
    options.fetch ?? ((input, init) => globalThis.fetch(input, init));
  const now = options.now ?? (() => Date.now());

  let cached: {
    readonly rows: readonly NormalizedGatewayUsageRow[];
    readonly expiresAt: number;
  } | null = null;
  let inFlight: Promise<readonly NormalizedGatewayUsageRow[]> | null = null;

  async function fetchSessions(): Promise<
    readonly NormalizedGatewayUsageRow[]
  > {
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (adminToken !== null)
        headers["authorization"] = `Bearer ${adminToken}`;
      const response = await doFetch(endpoint, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (!response.ok) {
        await response.body?.cancel();
        return [];
      }
      const raw: unknown = await response.json();
      const parsed = GatewaySessionUsageResponseSchema.safeParse(raw);
      if (!parsed.success) return [];
      const rows = Array.isArray(parsed.data)
        ? parsed.data
        : parsed.data.sessions;
      return rows.map((row) => normalizeRow(row));
    } catch {
      return [];
    }
  }

  async function refreshRows(): Promise<readonly NormalizedGatewayUsageRow[]> {
    const rows = await fetchSessions();
    cached = { rows, expiresAt: now() + cacheTtlMs };
    inFlight = null;
    return rows;
  }

  async function loadRows(): Promise<readonly NormalizedGatewayUsageRow[]> {
    if (cached !== null && now() < cached.expiresAt) {
      return cached.rows;
    }
    inFlight ??= refreshRows();
    return inFlight;
  }

  return {
    async resolveUsageForAgents(
      agents: readonly AgentRecord[],
    ): Promise<Record<string, AgentUsageSummary>> {
      if (agents.length === 0) return {};
      const rows = await loadRows();
      return joinUsageRowsToAgents(agents, rows);
    },
    clearCache() {
      cached = null;
      inFlight = null;
    },
  };
}
