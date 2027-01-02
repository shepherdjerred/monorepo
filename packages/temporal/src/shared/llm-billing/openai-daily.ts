import { getPricing } from "@shepherdjerred/llm-models";
import type { AccountEntry } from "@shepherdjerred/ops-clients/llm-billing/http.ts";
import { accountInfo, accountKey, type BilledDailyCost } from "./shared.ts";

type TokenUsage = {
  project_id: string | null;
  service_tier?: string | null | undefined;
  model: string;
  input_tokens: number;
  input_cached_tokens?: number | null | undefined;
  input_cache_write_tokens?: number | null | undefined;
  input_cache_write_12h_tokens?: number | null | undefined;
  output_tokens?: number | null | undefined;
};

type Bucket<T> = { startTime: number; result: T };
type Charge = { project_id: string | null; amount: { value: number } };

// Classify only provider-confirmed incentive usage. Never infer a free
// request from its size, model, or position in a daily aggregate.
const flagship = new Set([
  "gpt-6.2-sol",
  "gpt-6.1-sol",
  "gpt-6-astra",
  "gpt-6-sol",
  "gpt-5.6-sol",
  "gpt-5.5",
  "gpt-5.4",
  "gpt-5.2",
  "gpt-5.1",
  "gpt-5.1-codex",
  "gpt-5-codex",
  "gpt-5",
  "gpt-5-chat-latest",
  "gpt-4.5-preview",
  "gpt-4.1",
  "gpt-4o",
  "o3",
  "o1-preview",
  "o1",
]);
// Observed incentive traffic for Luna exceeds the flagship pool on its own.
const mini = new Set([
  "gpt-6-luna",
  "gpt-5.6-terra",
  "gpt-5.6-luna",
  "gpt-5.4-mini",
  "gpt-5.4-nano",
  "gpt-5.1-codex-mini",
  "gpt-5-mini",
  "gpt-5-nano",
  "gpt-4.1-mini",
  "gpt-4.1-nano",
  "gpt-4o-mini",
  "o4-mini",
  "o3-mini",
  "o1-mini",
  "codex-mini-latest",
]);
function group(model: string) {
  const id = model.replace(/-\d{4}-\d{2}-\d{2}$/u, "");
  if (flagship.has(id)) return "incentivized_flagship_tokens";
  if (mini.has(id)) return "incentivized_mini_tokens";
  return "incentivized_unclassified_tokens";
}

// Standard token rates only. The aggregate has no request boundaries for
// long-context multipliers, and tools are billed even on the incentive tier.
function savings(row: TokenUsage, at: Date) {
  const pricing = getPricing(row.model, at);
  const cached = row.input_cached_tokens;
  if (cached == null || pricing?.modality !== "text") return null;
  const writes = row.input_cache_write_tokens ?? 0;
  const longWrites = row.input_cache_write_12h_tokens ?? 0;
  const ordinary = row.input_tokens - cached - writes;
  if (ordinary < 0 || longWrites > writes) return null;
  const writeRate = pricing.cacheWrite ?? pricing.input;
  return (
    (ordinary * pricing.input +
      cached * (pricing.cachedInput ?? pricing.input) +
      (writes - longWrites) * writeRate +
      longWrites * (pricing.cacheWriteByTtl?.["12h"] ?? writeRate) +
      (row.output_tokens ?? 0) * pricing.output) /
    1_000_000
  );
}

export function openAiDaily(
  projects: ReadonlyMap<string, AccountEntry>,
  charges: readonly Bucket<Charge>[],
  usage: readonly Bucket<TokenUsage>[],
): BilledDailyCost[] {
  function createDay(start: number, id: string | null) {
    const project = accountInfo(projects, id);
    return {
      day: new Date(start * 1000).toISOString().slice(0, 10),
      account_id: project.accountId,
      account_name: project.account,
      account_status: project.archived
        ? ("archived" as const)
        : ("active" as const),
      is_complete: false as const,
      billed_usd: 0,
      cost_observed: false,
      reported_credit_usd: 0,
      incentive_observed: false,
      byModel: new Map<string, number>(),
      incentivized_flagship_tokens: 0,
      incentivized_mini_tokens: 0,
      incentivized_unclassified_tokens: 0,
      incentivized_savings_usd: 0,
      savings_estimated: true,
    };
  }
  const rows = new Map<string, ReturnType<typeof createDay>>();
  function getDay(start: number, id: string | null) {
    const key = JSON.stringify([start, accountKey(id)]);
    const existing = rows.get(key);
    if (existing !== undefined) return existing;
    const value = createDay(start, id);
    rows.set(key, value);
    return value;
  }
  for (const { startTime, result } of charges) {
    const row = getDay(startTime, result.project_id);
    const amount = result.amount.value;
    if (amount < 0) row.reported_credit_usd -= amount;
    else {
      row.billed_usd += amount;
      row.cost_observed = true;
    }
  }
  for (const { startTime, result } of usage) {
    const row = getDay(startTime, result.project_id);
    row.incentive_observed = true;
    if (
      result.service_tier !== "incentivized" &&
      result.service_tier !== "incentivized-tier"
    )
      continue;
    const count = result.input_tokens + (result.output_tokens ?? 0);
    row[group(result.model)] += count;
    row.byModel.set(result.model, (row.byModel.get(result.model) ?? 0) + count);
    const usd = savings(result, new Date(startTime * 1000));
    if (usd === null) row.savings_estimated = false;
    else row.incentivized_savings_usd += usd;
  }
  return [...rows.values()].map(({ byModel, ...row }) => ({
    ...row,
    incentivized_by_model: Object.fromEntries(byModel),
    savings_estimated: row.incentive_observed && row.savings_estimated,
    incentivized_savings_usd: row.savings_estimated
      ? row.incentivized_savings_usd
      : 0,
  }));
}
