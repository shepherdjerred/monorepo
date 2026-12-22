import type { AgentRecord, AgentUsageSummary } from "#shared/contract.ts";
import { isLiveAgentStatus } from "#domain/staleness.ts";
import {
  buildIdentityBatchParams,
  GatewaySessionUsageResponseSchema,
  nonEmpty,
  normalizeGatewayUsageRow,
  resolveSinceIso,
  USAGE_BATCH_SIZE,
  USAGE_QUERY_LIMIT,
  type NormalizedGatewayUsageRow,
} from "#infrastructure/llm-gateway-usage-schema.ts";

export const DEFAULT_USAGE_CACHE_TTL_MS = 15_000;
export const DEFAULT_USAGE_TIMEOUT_MS = 2000;

export type FetchLike = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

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

const MAX_CACHE_ENTRIES = 128;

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

  const cache = new Map<
    string,
    {
      readonly rows: readonly NormalizedGatewayUsageRow[];
      readonly expiresAt: number;
    }
  >();
  const inFlight = new Map<
    string,
    Promise<readonly NormalizedGatewayUsageRow[]>
  >();

  async function fetchSessions(
    params: URLSearchParams,
  ): Promise<readonly NormalizedGatewayUsageRow[]> {
    try {
      const headers: Record<string, string> = { accept: "application/json" };
      if (adminToken !== null) {
        headers["authorization"] = `Bearer ${adminToken}`;
      }
      const response = await doFetch(`${endpoint}?${params.toString()}`, {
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
      return rows.map((row) => normalizeGatewayUsageRow(row));
    } catch {
      return [];
    }
  }

  async function refreshQuery(
    cacheKey: string,
    params: URLSearchParams,
  ): Promise<readonly NormalizedGatewayUsageRow[]> {
    try {
      const rows = await fetchSessions(params);
      if (cache.size >= MAX_CACHE_ENTRIES) cache.clear();
      cache.set(cacheKey, { rows, expiresAt: now() + cacheTtlMs });
      return rows;
    } finally {
      inFlight.delete(cacheKey);
    }
  }

  async function loadQueryRows(
    params: URLSearchParams,
  ): Promise<readonly NormalizedGatewayUsageRow[]> {
    const cacheKey = params.toString();
    const cached = cache.get(cacheKey);
    if (cached !== undefined && now() < cached.expiresAt) {
      return cached.rows;
    }
    const pending = inFlight.get(cacheKey);
    if (pending !== undefined) return pending;
    const promise = refreshQuery(cacheKey, params);
    inFlight.set(cacheKey, promise);
    return promise;
  }

  return {
    async resolveUsageForAgents(
      agents: readonly AgentRecord[],
    ): Promise<Record<string, AgentUsageSummary>> {
      if (agents.length === 0) return {};
      const sinceIso = resolveSinceIso(agents, now());
      const batches: URLSearchParams[] = [];
      for (let i = 0; i < agents.length; i += USAGE_BATCH_SIZE) {
        batches.push(
          buildIdentityBatchParams(
            agents.slice(i, i + USAGE_BATCH_SIZE),
            sinceIso,
          ),
        );
      }
      const identityPages = await Promise.all(
        batches.map((params) => loadQueryRows(params)),
      );
      const matched = joinUsageRowsToAgents(agents, identityPages.flat());
      const unmatchedLive = agents.filter(
        (agent) =>
          matched[agent.key] === undefined &&
          isLiveAgentStatus(agent.status) &&
          nonEmpty(agent.hcTerminal) !== null &&
          (nonEmpty(agent.machineId) ?? nonEmpty(agent.hostname)) !== null,
      );
      if (unmatchedLive.length === 0) return matched;
      const hosts = [
        ...new Set(
          unmatchedLive.flatMap((agent) => {
            const host = nonEmpty(agent.machineId) ?? nonEmpty(agent.hostname);
            return host === null ? [] : [host];
          }),
        ),
      ].toSorted();
      const hostPages = await Promise.all(
        hosts.map((host) =>
          loadQueryRows(
            new URLSearchParams({
              host,
              since: sinceIso,
              limit: USAGE_QUERY_LIMIT,
            }),
          ),
        ),
      );
      return {
        ...matched,
        ...joinUsageRowsToAgents(unmatchedLive, hostPages.flat()),
      };
    },
    clearCache() {
      cache.clear();
      inFlight.clear();
    },
  };
}
