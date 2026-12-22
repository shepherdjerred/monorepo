import { z } from "zod";
import {
  AgentUsageSummarySchema,
  type AgentRecord,
  type AgentUsageSummary,
} from "#shared/contract.ts";

export const USAGE_BATCH_SIZE = 50;
export const USAGE_QUERY_LIMIT = "500";
const DEFAULT_LOOKBACK_MS = 30 * 24 * 60 * 60 * 1000;
const SINCE_BUFFER_MS = 60 * 60 * 1000;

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

export const GatewaySessionUsageResponseSchema = z.union([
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

export function nonEmpty(value: string | null | undefined): string | null {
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

export function normalizeGatewayUsageRow(
  raw: RawGatewayUsageRow,
): NormalizedGatewayUsageRow {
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

export function resolveSinceIso(
  agents: readonly AgentRecord[],
  nowMs: number,
): string {
  let earliestMs = Number.POSITIVE_INFINITY;
  for (const agent of agents) {
    const parsed = Date.parse(agent.startedAt);
    if (!Number.isNaN(parsed) && parsed < earliestMs) earliestMs = parsed;
  }
  const targetMs = Number.isFinite(earliestMs)
    ? Math.max(0, earliestMs - SINCE_BUFFER_MS)
    : Math.max(0, nowMs - DEFAULT_LOOKBACK_MS);
  return new Date(targetMs).toISOString();
}

export function buildIdentityBatchParams(
  batch: readonly AgentRecord[],
  sinceIso: string,
): URLSearchParams {
  const launchIds = new Set<string>();
  const sessionIds = new Set<string>();
  const agentKeys = new Set<string>();
  for (const agent of batch) {
    agentKeys.add(agent.key);
    const launchId = nonEmpty(agent.launchId);
    if (launchId !== null) launchIds.add(launchId);
    const sessionId = nonEmpty(agent.sessionId);
    if (sessionId !== null) sessionIds.add(sessionId);
  }
  const params = new URLSearchParams();
  if (launchIds.size > 0) {
    params.set("launch_ids", [...launchIds].toSorted().join(","));
  }
  if (sessionIds.size > 0) {
    params.set("session_ids", [...sessionIds].toSorted().join(","));
  }
  if (agentKeys.size > 0) {
    params.set("agent_keys", [...agentKeys].toSorted().join(","));
  }
  params.set("since", sinceIso);
  params.set("limit", USAGE_QUERY_LIMIT);
  return params;
}
