import { Temporal } from "@js-temporal/polyfill";
import type { OtlpTrace } from "@shepherdjerred/ops-clients/tempo-trace.ts";

import type { FixtureEvent } from "#modules/llm/reports/fixture-events.ts";

const PROMPTS = [
  "Find out why the import job retries forever and fix it.",
  "The unit test for the parser fails on empty input. What is wrong?",
  "Summarise the open review comments and answer the ones that are settled.",
  "Rename the option in every caller and update the documentation.",
] as const;
const STEPS = [
  "I will read the worker first, then look for the retry policy.",
  "The retry policy never marks the error as final. I will add that check.",
  "The change compiles. Next I will run the focused tests.",
  "All of the focused tests pass. The job now stops after a final error.",
] as const;
const TOOLS = [
  ["read_file", { path: "src/jobs/import.ts" }, "export const retries = 10;"],
  ["search", { query: "isFinalError" }, "src/jobs/errors.ts:14"],
  ["run_tests", { filter: "import" }, "12 passed, 0 failed"],
] as const;

function pick<T>(items: readonly [T, ...T[]] | readonly T[], index: number): T {
  const item = items[index % items.length];
  if (item === undefined) throw new Error("fixture list is empty");
  return item;
}

function anthropicMessages(turn: number): unknown[] {
  const messages: unknown[] = [{ role: "user", content: pick(PROMPTS, turn) }];
  for (let step = 0; step < Math.min(turn, 3); step += 1) {
    const [name, input, output] = pick(TOOLS, step);
    const id = `toolu_${String(step)}`;
    messages.push(
      {
        role: "assistant",
        content: [
          { type: "text", text: pick(STEPS, step) },
          { type: "tool_use", id, name, input },
        ],
      },
      {
        role: "user",
        content: [{ type: "tool_result", tool_use_id: id, content: output }],
      },
    );
  }
  return messages;
}

function openAiMessages(turn: number): unknown[] {
  const messages: unknown[] = [
    { role: "system", content: "You are a careful assistant." },
    { role: "user", content: pick(PROMPTS, turn) },
  ];
  for (let step = 0; step < Math.min(turn, 3); step += 1) {
    const [name, input, output] = pick(TOOLS, step);
    const id = `call_${String(step)}`;
    messages.push(
      {
        role: "assistant",
        content: pick(STEPS, step),
        tool_calls: [
          {
            id,
            type: "function",
            function: { name, arguments: JSON.stringify(input) },
          },
        ],
      },
      { role: "tool", tool_call_id: id, content: output },
    );
  }
  return messages;
}

function responseBody(event: FixtureEvent): Record<string, unknown> {
  if (event.status_code !== 200) {
    return {
      error: {
        type: event.status_code === 429 ? "rate_limit_error" : "overloaded",
        message: "Quota window temporarily exhausted (fixture)",
      },
    };
  }
  const text = pick(STEPS, event.turn_index);
  const [name, input] = pick(TOOLS, event.turn_index);
  const base = { id: `resp_${event.span_id.slice(-8)}`, model: event.model };
  if (event.provider === "anthropic") {
    return {
      ...base,
      role: "assistant",
      content: [
        { type: "text", text },
        { type: "tool_use", id: "toolu_next", name, input },
      ],
      stop_reason: "tool_use",
    };
  }
  return {
    ...base,
    choices: [
      {
        finish_reason: "tool_calls",
        message: {
          role: "assistant",
          content: text,
          tool_calls: [
            {
              id: "call_next",
              type: "function",
              function: { name, arguments: JSON.stringify(input) },
            },
          ],
        },
      },
    ],
  };
}

/** The archived request and response of one fixture event. */
export function archiveObjectFor(
  event: FixtureEvent,
  workload: string,
): Record<string, unknown> {
  const anthropic = event.provider === "anthropic";
  const durationMs = event.duration_ms ?? 0;
  return {
    traceId: event.trace_id,
    spanId: event.span_id,
    parentSpanId: null,
    billingMode: event.billing_mode,
    provider: event.provider,
    model: event.model,
    responseModel: event.response_model,
    operation: "chat",
    endpoint: anthropic ? "/v1/messages" : "/v1/chat/completions",
    caller: event.caller,
    workload,
    host: event.host,
    sessionId: event.session_id,
    launchId: event.launch_id,
    hcTerminal: event.hc_terminal,
    agentKey: event.agent_key,
    subject:
      event.subject === null
        ? null
        : { kind: event.subject[0], id: event.subject[1] },
    statusCode: event.status_code,
    durationMs,
    ...(event.ttft_ms === null ? {} : { ttftMs: event.ttft_ms }),
    catalogCostUsd: event.gross_catalog_cost_usd,
    usage: {
      input_tokens: event.input_tokens,
      cached_input_tokens: event.cached_input_tokens,
      cache_read_tokens: event.cache_read_tokens,
      cache_write_tokens: event.cache_write_tokens,
      output_tokens: event.output_tokens,
      total_tokens: event.input_tokens + event.output_tokens,
    },
    requestHeaders: {
      authorization: "[REDACTED]",
      "x-api-key": "[REDACTED]",
      "content-type": "application/json",
      "x-llm-caller": event.caller,
    },
    responseHeaders: {
      "content-type": "application/json",
      "x-request-id": `req_${event.span_id.slice(-8)}`,
    },
    requestBody: {
      model: event.model,
      max_tokens: 4096,
      ...(anthropic ? { system: "You are a careful assistant." } : {}),
      messages: anthropic
        ? anthropicMessages(event.turn_index)
        : openAiMessages(event.turn_index),
    },
    responseBody: responseBody(event),
    startedAt: event.created_at,
    endedAt: Temporal.Instant.from(event.created_at)
      .add({ milliseconds: durationMs })
      .toString(),
  };
}

/** Request spans as Tempo returns them. Seeded traces keep their own spans. */
export function tempoTraceFor(event: FixtureEvent): OtlpTrace {
  const start = Temporal.Instant.from(event.created_at).epochNanoseconds;
  const total = event.duration_ms ?? 0;
  const firstToken = event.ttft_ms ?? Math.round(total / 2);
  const span = (
    name: string,
    suffix: string,
    [from, to]: readonly [number, number],
  ): OtlpTrace["spans"][number] => ({
    traceId: event.trace_id,
    spanId:
      suffix === "" ? event.span_id : `${event.span_id.slice(0, 15)}${suffix}`,
    parentSpanId: suffix === "" ? null : event.span_id,
    name,
    startTimeUnixNano: String(start + BigInt(from) * 1_000_000n),
    endTimeUnixNano: String(start + BigInt(to) * 1_000_000n),
    status: event.status_code >= 400 ? "error" : "ok",
    statusMessage: null,
    serviceName: "llm-gateway",
    scopeName: "llm-gateway",
    attributes: {
      "gen_ai.system": event.provider,
      "gen_ai.request.model": event.model,
      "llm.caller": event.caller,
    },
    resourceAttributes: {
      "service.name": "llm-gateway",
      "host.name": event.host,
    },
    events: [],
  });
  return {
    traceId: event.trace_id,
    spans: [
      span("gen_ai.chat", "", [0, total]),
      span("policy.check", "a", [0, 12]),
      span("upstream.request", "b", [12, firstToken]),
      span("upstream.stream", "c", [
        firstToken,
        Math.max(firstToken, total - 6),
      ]),
    ],
  };
}
