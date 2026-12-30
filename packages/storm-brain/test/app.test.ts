import { describe, expect, test } from "vitest";
import { Registry } from "prom-client";
import { createBrainApp, type BrainAppDependencies } from "#src/app.ts";
import { createBrain } from "#src/brain.ts";
import { BrainUpstreamError } from "#src/decision.ts";
import type { BrainConfig } from "#src/config.ts";
import { createBrainMetrics } from "#src/metrics.ts";
import { ClassifyResponseSchema, OffenseSchema } from "#src/schemas.ts";
import type { AggregateLlmUsage } from "@shepherdjerred/llm-runtime";
import {
  parsePromptCachedDecisionWire,
  triageRequestBody,
} from "./fixtures.ts";

const TOKEN = "test-bearer-token-that-is-long-enough";

const config: BrainConfig = {
  bearerToken: TOKEN,
  model: "gpt-5.6-luna",
  decisionsModel: "gpt-6-luna",
  maxBodyBytes: 262_144,
  llmTimeoutMs: 1000,
  metricsPort: 9090,
  port: 3000,
};

function usage(overrides: Partial<AggregateLlmUsage> = {}): AggregateLlmUsage {
  return {
    tokens: {
      input: 10,
      output: 5,
      cachedInput: 0,
      cacheWrite: 0,
      reasoning: 0,
      total: 15,
    },
    catalogCostUsd: 0.000012,
    ...overrides,
  };
}

function dependencies(overrides: Partial<BrainAppDependencies> = {}) {
  const metrics = createBrainMetrics(new Registry());
  const logged: string[] = [];
  return {
    logged,
    metrics,
    app: createBrainApp(config, {
      brain: {
        moderate: async () => ({
          response: {
            version: 1,
            decision: "allow",
            category: "none",
            confidence: 1,
            reason: "clean",
            model: "moderation-fixture",
            costMicros: 0,
            scores: {},
          },
          usage: usage({ catalogCostUsd: 0 }),
        }),
        classify: async () => ({
          response: {
            offense: "spam",
            confidence: 0.9,
            label: "spam-burst",
            reasoning: "six identical lines",
            model: "gpt-6-luna",
            costMicros: 12,
          },
          usage: usage(),
        }),
        triage: async () => ({
          response: {
            priorityId: "normal",
            confidence: 0.8,
            duplicates: [],
            evidence: "the wall is gone",
            draftReply: "looking into it",
            resolve: false,
            resolutionNote: "",
            model: "gpt-5.6-luna",
            costMicros: 12,
          },
          usage: usage(),
        }),
        welcome: async () => ({
          response: {
            message:
              "hey Alice, welcome to the storm! lmk in chat if you hit any bugs or need help with anything",
            model: "gpt-5.6-luna",
            costMicros: 12,
          },
          usage: usage(),
        }),
      },
      logger: {
        info: (message: string) => {
          logged.push(`info:${message}`);
        },
        warn: (message: string) => {
          logged.push(`warn:${message}`);
        },
        error: (message: string) => {
          logged.push(`error:${message}`);
        },
      },
      metrics,
      ...overrides,
    }),
  };
}

const classifyBody = {
  player: { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "Alice" },
  lines: [{ text: "buy gold", at: "2017-06-01T12:00:00.000Z" }],
};

const triageBody = triageRequestBody();

const welcomeBody = {
  player: { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "Alice" },
  onlinePlayers: ["Bob"],
  isRejoin: false,
  recentWelcomes: ["hey Charlie, welcome to the storm!"],
};

function post(body: unknown, token: string | null = TOKEN) {
  return {
    method: "POST",
    headers: {
      // Null omits the header; undefined keeps the valid default.
      ...(token === null ? {} : { authorization: `Bearer ${token}` }),
      "content-type": "application/json",
    },
    body: typeof body === "string" ? body : JSON.stringify(body),
  } as const;
}

async function counter(
  metrics: ReturnType<typeof createBrainMetrics>,
  name: string,
  labels: Record<string, string>,
): Promise<number> {
  const scraped = await metrics.register.getMetricsAsJSON();
  const metric = scraped.find((candidate) => candidate.name === name);
  const sample = metric?.values.find(
    (value) =>
      value.labels !== undefined &&
      Object.entries(labels).every(
        ([key, expected]) => value.labels?.[key] === expected,
      ),
  );
  return typeof sample?.value === "number" ? sample.value : 0;
}

describe("storm-brain app", () => {
  test("probes answer", async () => {
    const { app } = dependencies();
    const livez = await app.request("/livez");
    expect(await livez.text()).toBe("ok\n");
    const readyz = await app.request("/readyz");
    expect(await readyz.json()).toEqual({
      status: "ready",
    });
  });

  test("classify decides", async () => {
    const { app, metrics } = dependencies();
    const response = await app.request("/v1/classify", post(classifyBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      offense: "spam",
      confidence: 0.9,
      model: "gpt-6-luna",
      costMicros: 12,
    });
    expect(
      await counter(metrics, "storm_brain_requests_total", {
        flow: "classify",
        outcome: "success",
      }),
    ).toBe(1);
    expect(
      await counter(metrics, "storm_brain_cost_micros_total", {
        flow: "classify",
      }),
    ).toBe(12);
    expect(
      await counter(metrics, "storm_brain_tokens_total", {
        flow: "classify",
        kind: "input",
      }),
    ).toBe(10);
  });

  test("triage decides", async () => {
    const { app } = dependencies();
    const response = await app.request("/v1/triage", post(triageBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      priorityId: "normal",
      resolve: false,
    });
  });

  test("welcome generates a casual greeting and records metrics", async () => {
    const { app, metrics } = dependencies();
    const response = await app.request("/v1/welcome", post(welcomeBody));

    expect(response.status).toBe(200);
    expect(await response.json()).toMatchObject({
      message:
        "hey Alice, welcome to the storm! lmk in chat if you hit any bugs or need help with anything",
      model: "gpt-5.6-luna",
      costMicros: 12,
    });
    expect(
      await counter(metrics, "storm_brain_requests_total", {
        flow: "welcome",
        outcome: "success",
      }),
    ).toBe(1);
    const bad = await app.request(
      "/v1/welcome",
      post({ ...welcomeBody, extra: true }),
    );
    expect(bad.status).toBe(400);
  });

  test("rejects missing and wrong bearer tokens", async () => {
    const { app } = dependencies();
    const missing = await app.request("/v1/classify", post(classifyBody, null));
    expect(missing.status).toBe(401);
    const wrong = await app.request(
      "/v1/triage",
      post(triageBody, "wrong-token-that-is-long-enough!!"),
    );
    expect(wrong.status).toBe(401);
  });

  test("rejects non-JSON bodies", async () => {
    const { app } = dependencies();
    const response = await app.request("/v1/classify", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "text/plain",
      },
      body: "hello",
    });
    expect(response.status).toBe(415);
  });

  test("rejects oversized and malformed bodies", async () => {
    const { app } = dependencies();
    const huge = await app.request("/v1/classify", {
      method: "POST",
      headers: {
        authorization: `Bearer ${TOKEN}`,
        "content-type": "application/json",
        "content-length": "999999999",
      },
      body: "{}",
    });
    expect(huge.status).toBe(413);

    const malformed = await app.request("/v1/classify", post("{nope"));
    expect(malformed.status).toBe(400);

    const wrongShape = await app.request(
      "/v1/classify",
      post({ player: { id: "x", name: "Alice" } }),
    );
    expect(wrongShape.status).toBe(400);

    const unknownKeys = await app.request(
      "/v1/classify",
      post({ ...classifyBody, bogus: 1 }),
    );
    expect(unknownKeys.status).toBe(400);
  });

  test("charges billed usage and reports when the upstream call fails", async () => {
    const reports: string[] = [];
    const { app, metrics } = dependencies({
      reportError: (_error, flow) => reports.push(flow),
      brain: {
        moderate: async () => {
          throw new BrainUpstreamError("unreachable", undefined);
        },
        classify: async () => {
          throw new BrainUpstreamError("timeout", usage());
        },
        triage: async () => {
          throw new BrainUpstreamError("unreachable", undefined);
        },
        welcome: async () => {
          throw new BrainUpstreamError("unreachable", undefined);
        },
      },
    });
    const billed = await app.request("/v1/classify", post(classifyBody));
    expect(billed.status).toBe(502);
    expect(reports).toEqual(["classify"]);
    expect(
      await counter(metrics, "storm_brain_requests_total", {
        flow: "classify",
        outcome: "upstream_error",
      }),
    ).toBe(1);
    expect(
      await counter(metrics, "storm_brain_cost_micros_total", {
        flow: "classify",
      }),
    ).toBe(12);

    const unbilled = await app.request("/v1/triage", post(triageBody));
    expect(unbilled.status).toBe(502);
    expect(reports).toEqual(["classify", "triage"]);
    expect(
      await counter(metrics, "storm_brain_cost_micros_total", {
        flow: "triage",
      }),
    ).toBe(0);
  });

  test("maps unexpected failures to 500", async () => {
    const reports: string[] = [];
    const { app, metrics } = dependencies({
      reportError: (_error, flow) => reports.push(flow),
      brain: {
        moderate: async () => {
          throw new Error("boom");
        },
        classify: async () => {
          throw new Error("boom");
        },
        triage: async () => {
          throw new Error("boom");
        },
        welcome: async () => {
          throw new Error("boom");
        },
      },
    });
    const response = await app.request("/v1/classify", post(classifyBody));
    expect(response.status).toBe(500);
    expect(reports).toEqual(["classify"]);
    expect(
      await counter(metrics, "storm_brain_requests_total", {
        flow: "classify",
        outcome: "error",
      }),
    ).toBe(1);
  });
});

describe("storm-brain classify decisions", () => {
  test("live createBrain /v1/classify uses runtime.decide() on gpt-6-luna for clean, offense, refusal, and HTTP error responses", async () => {
    const calls: { url: string; body: unknown }[] = [];
    let mode: "none" | "advertising" | "refusal" | "http_error" = "none";

    const brain = createBrain({
      model: "gpt-6-luna",
      decisionsModel: "gpt-6-luna",
      timeoutMs: 5000,
      credentials: {
        gateway: { url: "https://llm-gateway.test", apiKey: "gw_test" },
      },
      fetcher: async (url, init) => {
        calls.push({
          url,
          body: JSON.parse(typeof init.body === "string" ? init.body : "{}"),
        });
        if (mode === "http_error") {
          return Response.json(
            { error: { message: "upstream unavailable" } },
            { status: 503 },
          );
        }
        return Response.json({
          id: "dec_cls_1",
          model: "gpt-6-luna",
          answers:
            mode === "refusal"
              ? [{ type: "refusal", name: "offense" }]
              : mode === "none"
                ? [
                    {
                      type: "choice",
                      name: "offense",
                      choice: "none",
                      confidence: 0.92,
                      probabilities: [
                        { value: "none", probability: 0.92 },
                        { value: "advertising", probability: 0.08 },
                      ],
                    },
                  ]
                : [
                    {
                      type: "choice",
                      name: "offense",
                      choice: "advertising",
                      confidence: 0.88,
                      probabilities: [
                        { value: "advertising", probability: 0.88 },
                        { value: "none", probability: 0.12 },
                      ],
                    },
                  ],
          usage: {
            input_tokens: 30_000,
            input_tokens_details: { cached_tokens: 10_000 },
            output_tokens: 0,
            total_tokens: 30_000,
          },
        });
      },
    });

    const { app, metrics } = dependencies({ brain });

    const cleanResponse = await app.request(
      "/v1/classify",
      post({
        player: { id: "f47ac10b-58cc-4372-a567-0e02b2c3d479", name: "Alice" },
        lines: [
          { text: "found an unlocked chest!", at: "2017-06-01T12:00:00.000Z" },
        ],
      }),
    );
    expect(cleanResponse.status).toBe(200);
    const cleanPayload = ClassifyResponseSchema.parse(
      await cleanResponse.json(),
    );
    expect(cleanPayload.offense).toBeNull();
    expect(cleanPayload.confidence).toBeCloseTo(0.08, 6);
    expect(cleanPayload.label).toBe("clean");
    expect(cleanPayload.reasoning).toBe("No actionable chat offense detected.");
    expect(cleanPayload.model).toBe("gpt-6-luna");
    expect(cleanPayload.costMicros).toBe(2100);

    expect(calls[0]?.url).toBe("https://llm-gateway.test/openai/v1/decisions");
    const wire = parsePromptCachedDecisionWire(
      calls[0]?.body,
      "storm-brain:classify:v1",
    );
    expect(String(wire.input[1]?.content)).toContain("Alice");
    expect(wire.questions).toHaveLength(1);
    expect(wire.questions[0]?.name).toBe("offense");
    expect(wire.questions[0]?.choices.map((choice) => choice.value)).toEqual([
      "none",
      ...OffenseSchema.options,
    ]);

    mode = "advertising";
    const offenseResponse = await app.request(
      "/v1/classify",
      post(classifyBody),
    );
    expect(offenseResponse.status).toBe(200);
    const offensePayload = ClassifyResponseSchema.parse(
      await offenseResponse.json(),
    );
    expect(offensePayload).toEqual({
      offense: "advertising",
      confidence: 0.88,
      label: "advertising",
      reasoning:
        "External server promotion or real-money trading solicitation detected.",
      model: "gpt-6-luna",
      costMicros: 2100,
    });

    mode = "refusal";
    const refusalResponse = await app.request(
      "/v1/classify",
      post(classifyBody),
    );
    expect(refusalResponse.status).toBe(200);
    const refusalPayload = ClassifyResponseSchema.parse(
      await refusalResponse.json(),
    );
    expect(refusalPayload).toEqual({
      offense: "spam",
      confidence: 0.5,
      label: "refusal-review",
      reasoning:
        "Classifier declined; below auto-action threshold for staff awareness.",
      model: "gpt-6-luna",
      costMicros: 2100,
    });

    expect(
      await counter(metrics, "storm_brain_tokens_total", {
        flow: "classify",
        kind: "output",
      }),
    ).toBe(0);

    mode = "http_error";
    const errorResponse = await app.request("/v1/classify", post(classifyBody));
    expect(errorResponse.status).toBe(502);
  });
});
