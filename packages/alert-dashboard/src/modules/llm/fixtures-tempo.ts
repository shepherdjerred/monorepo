import { Temporal } from "@js-temporal/polyfill";
import type { OtlpTrace } from "@shepherdjerred/ops-clients/tempo-trace.ts";

import { systemClock, toContractDate } from "#shared/time";

import type { TraceArchiveRow } from "./schema.ts";

export const FIXTURE_LLM_TRACE_IDS = {
  hermesClaude: "aaaa1111bbbb2222cccc3333dddd4444",
  scoutOpenai: "bbbb2222cccc3333dddd4444eeee5555",
  temporalCodex: "cccc3333dddd4444eeee5555ffff6666",
  streambotGroq: "dddd4444eeee5555ffff6666aaaa7777",
  stormBrainGrok: "eeee5555ffff6666aaaa7777bbbb8888",
  tasknotesGemini: "ffff6666aaaa7777bbbb8888cccc9999",
} as const;

export function buildArchiveObject(
  row: TraceArchiveRow,
  workload: string,
): Record<string, unknown> {
  return {
    traceId: row.trace_id,
    spanId: row.span_id,
    parentSpanId: row.parent_span_id,
    billingMode: row.billing_mode,
    provider: row.provider,
    model: row.model,
    responseModel: row.model,
    operation: "chat",
    endpoint:
      row.provider === "anthropic" ? "/v1/messages" : "/v1/chat/completions",
    caller: row.caller,
    workload,
    host: row.host,
    sessionId: row.session_id,
    subject:
      row.subject_kind !== null && row.subject_id !== null
        ? { kind: row.subject_kind, id: row.subject_id }
        : null,
    statusCode: row.status_code,
    durationMs: 840,
    catalogCostUsd: row.cost_usd,
    usage: {
      input_tokens: row.input_tokens,
      cached_input_tokens: Math.round(row.input_tokens * 0.25),
      output_tokens: row.output_tokens,
      total_tokens: row.input_tokens + row.output_tokens,
    },
    requestHeaders: {
      authorization: "[REDACTED]",
      "x-api-key": "[REDACTED]",
      "content-type": "application/json",
      "x-llm-caller": row.caller,
    },
    responseHeaders: {
      "content-type": "application/json",
      "x-request-id": `req_${row.span_id.slice(0, 8)}`,
    },
    requestBody: {
      model: row.model,
      messages: [
        {
          role: "user",
          content: `Fixture request for ${row.caller} (${row.provider}/${row.model}) — credential [REDACTED]`,
        },
      ],
    },
    responseBody:
      row.status_code === 200
        ? {
            id: `resp_${row.span_id.slice(0, 8)}`,
            model: row.model,
            choices: [
              {
                message: {
                  role: "assistant",
                  content: `Completed ${row.caller} turn cleanly via ${row.billing_mode} route.`,
                },
              },
            ],
          }
        : {
            error: {
              type: "rate_limit_error",
              message: "Quota window temporarily exhausted (fixture)",
            },
          },
    startedAt: row.started_at,
    endedAt: Temporal.Instant.from(row.started_at)
      .add({ milliseconds: 840 })
      .toString(),
  };
}

export function buildTempoTraces(): ReadonlyMap<string, OtlpTrace> {
  const now = systemClock.now();
  const buildSpan = (opts: {
    readonly traceId: string;
    readonly spanId: string;
    readonly minutesAgo: number;
    readonly durationNs: bigint;
    readonly attributes: Record<string, unknown>;
    readonly host: string;
  }): OtlpTrace => {
    const startNs = now.subtract({ minutes: opts.minutesAgo }).epochNanoseconds;
    return {
      traceId: opts.traceId,
      spans: [
        {
          traceId: opts.traceId,
          spanId: opts.spanId,
          parentSpanId: null,
          name: "gen_ai.chat",
          startTimeUnixNano: String(startNs),
          endTimeUnixNano: String(startNs + opts.durationNs),
          status: "ok",
          statusMessage: null,
          serviceName: "llm-gateway",
          scopeName: "llm-gateway",
          attributes: opts.attributes,
          resourceAttributes: {
            "service.name": "llm-gateway",
            "host.name": opts.host,
          },
          events: [],
        },
      ],
    };
  };
  return new Map([
    [
      FIXTURE_LLM_TRACE_IDS.hermesClaude,
      buildSpan({
        traceId: FIXTURE_LLM_TRACE_IDS.hermesClaude,
        spanId: "1000000000000001",
        minutesAgo: 8,
        durationNs: 840_000_000n,
        attributes: {
          "gen_ai.system": "anthropic",
          "gen_ai.request.model": "claude-sonnet-4-5",
          "llm.billing_mode": "subscription",
          "llm.caller": "hermes",
          "gen_ai.usage.input_tokens": 4200,
          "gen_ai.usage.output_tokens": 680,
        },
        host: "macbook",
      }),
    ],
    [
      FIXTURE_LLM_TRACE_IDS.scoutOpenai,
      buildSpan({
        traceId: FIXTURE_LLM_TRACE_IDS.scoutOpenai,
        spanId: "2000000000000002",
        minutesAgo: 19,
        durationNs: 840_000_000n,
        attributes: {
          "gen_ai.system": "openai",
          "gen_ai.request.model": "gpt-5.4",
          "llm.billing_mode": "api",
          "llm.caller": "scout-for-lol",
          "gen_ai.usage.input_tokens": 3100,
          "gen_ai.usage.output_tokens": 510,
          "llm.gateway.started_at": toContractDate(
            now.subtract({ minutes: 19 }),
          ).toISOString(),
        },
        host: "k8s-worker-01",
      }),
    ],
  ]);
}
