import type { OtlpTrace } from "@shepherdjerred/ops-clients/tempo-trace.ts";

import { systemClock, toContractDate } from "#shared/time";

export const FIXTURE_LLM_TRACE_IDS = {
  hermesClaude: "aaaa1111bbbb2222cccc3333dddd4444",
  scoutOpenai: "bbbb2222cccc3333dddd4444eeee5555",
  temporalCodex: "cccc3333dddd4444eeee5555ffff6666",
  streambotGroq: "dddd4444eeee5555ffff6666aaaa7777",
  stormBrainGrok: "eeee5555ffff6666aaaa7777bbbb8888",
  tasknotesGemini: "ffff6666aaaa7777bbbb8888cccc9999",
} as const;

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
