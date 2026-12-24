/** What is known about one request, from the ledger or from its archive. */
import { z } from "zod";

import type { SessionTurn } from "#modules/llm/reports/schema.ts";
import type {
  TraceArchiveRow,
  TracePayloadHydration,
} from "#modules/llm/schema.ts";
import { recordedTraceCostUsd } from "#modules/llm/trace-cost.ts";

export type RequestFacts = {
  readonly provider: string;
  readonly model: string;
  readonly billingMode: string;
  readonly caller: string;
  readonly host: string | null;
  readonly status: number;
  readonly startedAt: string;
  readonly durationMs: number | null;
  readonly ttftMs: number | null;
  readonly serviceTier: string | null;
  readonly inputTokens: number;
  /** Null when only the archive row is known, which has no cache split. */
  readonly cache: {
    readonly cachedInput: number;
    readonly read: number;
    readonly write: number;
  } | null;
  readonly outputTokens: number;
  readonly reasoningTokens: number | null;
  readonly costUsd: number | null;
  readonly costBasis: string | null;
  readonly costBasisModel: string | null;
  readonly grossUsd: number | null;
  readonly discountUsd: number | null;
};

export function factsFromTurn(turn: SessionTurn): RequestFacts {
  return {
    provider: turn.provider,
    model: turn.model,
    billingMode: turn.billing_mode,
    caller: turn.caller,
    host: turn.host,
    status: turn.status_code,
    startedAt: turn.created_at,
    durationMs: turn.duration_ms,
    ttftMs: turn.ttft_ms,
    serviceTier: turn.service_tier,
    inputTokens: turn.input_tokens,
    cache: {
      cachedInput: turn.cached_input_tokens,
      read: turn.cache_read_tokens,
      write: turn.cache_write_tokens,
    },
    outputTokens: turn.output_tokens,
    reasoningTokens: turn.reasoning_tokens,
    costUsd: turn.cost_basis === "unknown" ? null : turn.cost_usd,
    costBasis: turn.cost_basis,
    costBasisModel: turn.cost_basis_model,
    grossUsd: turn.gross_catalog_cost_usd,
    discountUsd: turn.complimentary_discount_usd,
  };
}

const ArchiveFactsSchema = z.object({
  durationMs: z.number().nullish(),
  ttftMs: z.number().nullish(),
  usage: z
    .object({
      cached_input_tokens: z.number(),
      cache_read_tokens: z.number(),
      cache_write_tokens: z.number(),
      reasoning_tokens: z.number().nullish(),
      service_tier: z.string().nullish(),
    })
    .nullish(),
});

export function factsFromTrace(
  row: TraceArchiveRow,
  payload: TracePayloadHydration | undefined,
): RequestFacts {
  const archive = ArchiveFactsSchema.safeParse(payload?.archive_object).data;
  const usage = archive?.usage ?? null;
  return {
    provider: row.provider,
    model: row.model,
    billingMode: row.billing_mode,
    caller: row.caller,
    host: row.host,
    status: row.status_code,
    startedAt: row.started_at,
    durationMs: archive?.durationMs ?? null,
    ttftMs: archive?.ttftMs ?? null,
    serviceTier: usage?.service_tier ?? null,
    inputTokens: row.input_tokens,
    cache:
      usage === null
        ? null
        : {
            cachedInput: usage.cached_input_tokens,
            read: usage.cache_read_tokens,
            write: usage.cache_write_tokens,
          },
    outputTokens: row.output_tokens,
    reasoningTokens: usage?.reasoning_tokens ?? null,
    costUsd: recordedTraceCostUsd(row),
    costBasis: row.cost_basis ?? null,
    costBasisModel: row.cost_basis_model ?? null,
    grossUsd: null,
    discountUsd: null,
  };
}

type PromptSplit = {
  readonly uncached: number;
  readonly cached: number;
  readonly written: number;
  readonly hitRate: number | null;
};

/**
 * OpenAI counts cache writes within the input total. The others report writes,
 * and Anthropic its reads too, beside it.
 */
export function splitPrompt(prompt: {
  readonly provider: string;
  readonly input: number;
  readonly cachedInput: number;
  readonly read: number;
  readonly write: number;
}): PromptSplit {
  const { provider, input, cachedInput, read, write } = prompt;
  const within = provider === "openai" ? write : 0;
  const cached = cachedInput + read;
  const uncached = Math.max(0, input - cachedInput - within);
  const total = uncached + cached + write;
  return {
    uncached,
    cached,
    written: write,
    hitRate: total === 0 ? null : cached / total,
  };
}

export function promptSplit(facts: RequestFacts): PromptSplit | null {
  return facts.cache === null
    ? null
    : splitPrompt({
        provider: facts.provider,
        input: facts.inputTokens,
        ...facts.cache,
      });
}
