import { createLlmRuntime } from "@shepherdjerred/llm-runtime";
import { generateText } from "ai";
import { afterEach, expect, test, vi } from "vitest";
import {
  OPENAI_BUDGET_CODES,
  ProviderBudgetExceeded,
  providerBudgetFailure,
  rejectOpenAiBudgetResponses,
} from "./provider-budget.ts";
import {
  providerBudgetDeferredTotal,
  readAiProviderBudgetDeferredCount,
  recordAiProviderBudgetDeferred,
} from "#observability/metrics-ai-budget.ts";
import { OPENAI_WORKLOAD_CREDENTIALS } from "#shared/agent/openai-workload-credentials.ts";

afterEach(() => {
  vi.unstubAllEnvs();
});

test("OpenAI spend-limit responses leave the SDK retry loop after one request", async () => {
  const gatewayUrl = "https://llm-gateway.test";
  vi.stubEnv("LLM_GATEWAY_URL", gatewayUrl);
  let requests = 0;
  const runtime = createLlmRuntime({
    service: "test",
    appName: "test",
    credentials: { gateway: { url: gatewayUrl, apiKey: "gw_test" } },
    fetch: rejectOpenAiBudgetResponses(async () => {
      requests += 1;
      return Response.json(
        {
          error: {
            code: "project_spend_limit_exceeded",
            message: "provider-private detail",
          },
        },
        {
          status: 429,
          headers: { "retry-after": "Fri, 20 Nov 2026 15:00:00 GMT" },
        },
      );
    }),
  });
  const result = await generateText({
    model: runtime.languageModel("gpt-6.1-sol"),
    prompt: "Test isolation",
    maxRetries: 2,
  }).catch((error: unknown) => providerBudgetFailure(error));
  expect(result).toMatchObject({
    code: "project_spend_limit_exceeded",
    message: "OpenAI budget unavailable (project_spend_limit_exceeded)",
    retryAt: "2026-11-20T15:00:00.000Z",
  });
  expect(requests).toBe(1);
});

test("gateway-routed OpenAI spend-limit responses fast-fail after one request", async () => {
  const gatewayUrl = "http://llm-gateway.llm-gateway.svc.cluster.local:7480";
  vi.stubEnv("LLM_GATEWAY_URL", gatewayUrl);
  let requests = 0;
  const runtime = createLlmRuntime({
    service: "test",
    appName: "test",
    credentials: { gateway: { url: gatewayUrl, apiKey: "gw-test-key" } },
    fetch: rejectOpenAiBudgetResponses(async () => {
      requests += 1;
      return Response.json(
        {
          error: {
            code: "project_spend_limit_exceeded",
            message: "Your API project has reached its spend limit.",
          },
        },
        {
          status: 429,
          headers: { "retry-after": "Fri, 20 Nov 2026 16:00:00 GMT" },
        },
      );
    }),
  });
  const result = await generateText({
    model: runtime.languageModel("gpt-6.1-sol"),
    prompt: "Test gateway isolation",
    maxRetries: 2,
  }).catch((error: unknown) => providerBudgetFailure(error));
  expect(result).toMatchObject({
    code: "project_spend_limit_exceeded",
    retryAt: "2026-11-20T16:00:00.000Z",
  });
  expect(requests).toBe(1);
});

test("gateway OpenAI spend-limit text in message fast-fails even with generic 429 code", async () => {
  const gatewayUrl = "http://llm-gateway.internal:7480";
  const fetchProvider = rejectOpenAiBudgetResponses(
    async () =>
      Response.json(
        {
          error: {
            code: "rate_limit_exceeded",
            message:
              "This project has reached its configured enforced spend limit.",
          },
        },
        { status: 429 },
      ),
    { gatewayUrl },
  );
  await expect(
    fetchProvider(`${gatewayUrl}/openai/v1/responses`),
  ).rejects.toThrow(ProviderBudgetExceeded);
});

test("gateway non-OpenAI paths and non-matching hosts are not intercepted", async () => {
  const gatewayUrl = "http://llm-gateway.llm-gateway.svc.cluster.local:7480";
  vi.stubEnv("LLM_GATEWAY_URL", gatewayUrl);
  const fetchProvider = rejectOpenAiBudgetResponses(async () =>
    Response.json(
      { error: { code: "project_spend_limit_exceeded" } },
      { status: 429 },
    ),
  );
  const anthropicResponse = await fetchProvider(
    `${gatewayUrl}/anthropic/v1/messages`,
  );
  expect(anthropicResponse.status).toBe(429);

  const otherHostResponse = await fetchProvider(
    "https://other.example.com/openai/v1/responses",
  );
  expect(otherHostResponse.status).toBe(429);
});

test("ordinary HTTP 429 responses retain their retry headers and original body", async () => {
  const fetchProvider = rejectOpenAiBudgetResponses(async () =>
    Response.json(
      { error: { code: "rate_limit_exceeded" } },
      {
        status: 429,
        headers: { "retry-after": "12" },
      },
    ),
  );
  const response = await fetchProvider("https://api.openai.com/v1/responses");
  expect(response.status).toBe(429);
  expect(response.headers.get("retry-after")).toBe("12");
  expect(await response.json()).toEqual({
    error: { code: "rate_limit_exceeded" },
  });
});

test.each([
  "Your API project has reached its spend limit.",
  "This project has reached its configured enforced spend limit.",
])(
  "Codex Agent SDK project spend-limit text is a budget failure: %s",
  (text) => {
    const error = new Error("Codex Agent SDK run failed", {
      cause: new Error(text),
    });
    expect(providerBudgetFailure(error)?.code).toBe(
      "project_spend_limit_exceeded",
    );
  },
);

test("pre-initializes temporal_ai_provider_budget_deferred_total for every OpenAI workload and budget code", async () => {
  const metric = await providerBudgetDeferredTotal.get();
  const pairs = new Set(
    metric.values.map(
      (entry) =>
        `${String(entry.labels["workload"])}\u0000${String(entry.labels["code"])}`,
    ),
  );
  for (const workload of Object.keys(OPENAI_WORKLOAD_CREDENTIALS)) {
    for (const code of OPENAI_BUDGET_CODES) {
      expect(pairs.has(`${workload}\u0000${code}`)).toBe(true);
    }
  }
  const before = await readAiProviderBudgetDeferredCount(
    "glitter-context",
    "project_spend_limit_exceeded",
  );
  recordAiProviderBudgetDeferred(
    "glitter-context",
    "project_spend_limit_exceeded",
  );
  expect(
    await readAiProviderBudgetDeferredCount(
      "glitter-context",
      "project_spend_limit_exceeded",
    ),
  ).toBe(before + 1);
});
