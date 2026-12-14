import { MODELS } from "@shepherdjerred/llm-models";
import { z } from "zod";
import { parseRecord, stringValue } from "#lib/history/query/text.ts";
import { codexUsageCounts } from "#lib/history/sources/codex-usage.ts";
import { catalogCost } from "#lib/history/usage-cost.ts";
import { AgentUsageLimitSchema, type AgentUsageLimit } from "./usage-types.ts";

const UsageCostSchema = z.object({
  costUsd: z.number().nonnegative().default(0),
  costComplete: z.boolean().default(true),
  hasBillableUsage: z.boolean().default(false),
  cumulativeTokens: z.number().int().nonnegative().optional(),
});

type UsageCost = z.infer<typeof UsageCostSchema>;

export const CodexUsageSummarySchema = z.object({
  model: z.string().optional(),
  effort: z.string().optional(),
  contextUsedPercent: z.number().min(0).max(100).optional(),
  tokenCount: UsageCostSchema.optional(),
  tokenUsageRecord: UsageCostSchema.optional(),
  corruptLineSeen: z.boolean().default(false),
  limits: z.array(AgentUsageLimitSchema).default([]),
});

export type CodexUsageSummary = z.infer<typeof CodexUsageSummarySchema>;

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

// Matches the Codex TUI context-used calculation from token_usage.rs.
const BASELINE_TOKENS = 12_000;
export function codexContextUsed(
  activeTokens: number,
  contextWindow: number,
): number {
  if (contextWindow <= BASELINE_TOKENS) return 100;
  const effectiveWindow = contextWindow - BASELINE_TOKENS;
  const used = Math.max(0, activeTokens - BASELINE_TOKENS);
  const remaining = Math.max(0, effectiveWindow - used);
  return 100 - Math.round((remaining / effectiveWindow) * 100);
}

function windowLabel(minutes: number | undefined, fallback: string): string {
  switch (minutes) {
    case undefined:
      return fallback;
    case 300:
      return "5-hour";
    case 10_080:
      return "Weekly";
    default:
      return `${String(minutes)} min`;
  }
}

function parseLimit(
  snapshot: Record<string, unknown>,
  key: "primary" | "secondary",
): AgentUsageLimit | undefined {
  const window = parseRecord(snapshot[key]);
  if (window === null) return undefined;
  const bucket = stringValue(snapshot["limit_id"]) ?? "codex";
  const name = stringValue(snapshot["limit_name"]);
  const id = `${bucket}:${key}`;
  const duration = windowLabel(
    count(window["window_minutes"]),
    key === "primary" ? "Primary window" : "Secondary window",
  );
  const usedPercent = window["used_percent"];
  const resetSeconds = count(window["resets_at"]);
  const result = AgentUsageLimitSchema.safeParse({
    id,
    label: name === null ? duration : `${name} ${duration}`,
    usedPercent: typeof usedPercent === "number" ? usedPercent : undefined,
    resetsAt: resetSeconds === undefined ? undefined : resetSeconds * 1000,
  });
  return result.success ? result.data : undefined;
}

function updateLimits(summary: CodexUsageSummary, value: unknown): void {
  const snapshot = parseRecord(value);
  if (snapshot === null) return;
  const bucket = stringValue(snapshot["limit_id"]) ?? "codex";
  const limits = summary.limits.filter(
    (limit) =>
      limit.id !== `${bucket}:primary` && limit.id !== `${bucket}:secondary`,
  );
  for (const key of ["primary", "secondary"] as const) {
    const limit = parseLimit(snapshot, key);
    if (limit !== undefined) limits.push(limit);
  }
  summary.limits = limits;
}

function applyModel(
  summary: CodexUsageSummary,
  model: unknown,
  effort: unknown,
): void {
  const nextModel = stringValue(model);
  const nextEffort = stringValue(effort);
  if (nextModel !== null && nextModel !== summary.model) {
    summary.model = nextModel;
    summary.effort = undefined;
  }
  if (nextEffort !== null) summary.effort = nextEffort;
}

function recordCost(
  summary: UsageCost,
  usage: Record<string, unknown>,
  cumulative: Record<string, unknown> | null,
  context: {
    model: string | undefined;
    filePath: string;
    occurredAt: string | undefined;
  },
): void {
  const total = count(cumulative?.["total_tokens"]);
  const last = count(usage["total_tokens"]);
  if (total !== undefined) {
    if (total === summary.cumulativeTokens) return;
    if (
      last !== undefined &&
      total - (summary.cumulativeTokens ?? 0) !== last
    ) {
      // A cumulative jump without the corresponding request cannot be priced
      // safely, for example when a fork inherits another thread's usage.
      summary.costComplete = false;
    }
    summary.cumulativeTokens = total;
  }

  try {
    const counts = codexUsageCounts(usage, {
      filePath: context.filePath,
      lineNumber: 0,
    });
    const cost = catalogCost(
      [context.model ?? "unknown"],
      counts,
      MODELS,
      context.occurredAt,
    );
    summary.hasBillableUsage ||= counts.inputTokens + counts.outputTokens > 0;
    summary.costUsd += cost.costUsd ?? 0;
    summary.costComplete &&= cost.costComplete;
  } catch {
    // Preserve model, context and limits while withholding an incomplete cost.
    summary.costComplete = false;
  }
}

function applyTokenCount(
  summary: CodexUsageSummary,
  payload: Record<string, unknown>,
  filePath: string,
  occurredAt: string | undefined,
): void {
  updateLimits(summary, payload["rate_limits"]);
  const info = parseRecord(payload["info"]);
  const last = parseRecord(info?.["last_token_usage"]);
  if (last === null) return;
  const tokens = count(last["total_tokens"]);
  const window = count(info?.["model_context_window"]);
  summary.contextUsedPercent =
    tokens !== undefined && window !== undefined && window > 0
      ? codexContextUsed(tokens, window)
      : undefined;
  // Current rollouts can write both formats for the same request. Accumulate
  // them separately and prefer token_count, whose cumulative values dedupe
  // quota updates and compaction records.
  summary.tokenCount ??= UsageCostSchema.parse({});
  recordCost(
    summary.tokenCount,
    last,
    parseRecord(info?.["total_token_usage"]),
    { model: summary.model, filePath, occurredAt },
  );
}

export function applyCodexUsageEvent(
  summary: CodexUsageSummary,
  value: unknown,
  filePath: string,
): void {
  const record = parseRecord(value);
  const payload = parseRecord(record?.["payload"]);
  if (payload === null) return;
  const occurredAt = stringValue(record?.["timestamp"]) ?? undefined;
  if (record?.["type"] === "turn_context") {
    applyModel(summary, payload["model"], payload["effort"]);
  } else if (record?.["type"] === "event_msg") {
    if (payload["type"] === "thread_settings_applied") {
      const settings = parseRecord(payload["thread_settings"]);
      applyModel(summary, settings?.["model"], settings?.["reasoning_effort"]);
    } else if (payload["type"] === "token_count") {
      applyTokenCount(summary, payload, filePath, occurredAt);
    }
  } else if (
    record?.["type"] === "token_usage_record" &&
    summary.tokenCount === undefined
  ) {
    const usage = parseRecord(payload["turn_token_usage"]);
    if (usage !== null) {
      const total = parseRecord(payload["thread_token_usage"]);
      summary.tokenUsageRecord ??= UsageCostSchema.parse({});
      recordCost(summary.tokenUsageRecord, usage, total, {
        model: summary.model,
        filePath,
        occurredAt,
      });
    }
  }
}
