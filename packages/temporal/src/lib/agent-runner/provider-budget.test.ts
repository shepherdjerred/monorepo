import { createLlmRuntime } from "@shepherdjerred/llm-runtime";
import { generateText } from "ai";
import { expect, test } from "vitest";
import {
  providerBudgetFailure,
  rejectOpenAiBudgetResponses,
} from "./provider-budget.ts";

test("OpenAI spend-limit responses leave the SDK retry loop after one request", async () => {
  let requests = 0;
  const runtime = createLlmRuntime({
    service: "test",
    appName: "test",
    credentials: { openai: { apiKey: "test-key" } },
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
