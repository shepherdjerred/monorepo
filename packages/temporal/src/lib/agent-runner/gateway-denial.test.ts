import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, test } from "vitest";
import {
  agentTurnExecutionError,
  failOnGatewayDenial,
  isAuthOrQuotaFailure,
} from "./errors.ts";

/** What the Codex CLI reports when the gateway answers 403. */
const CODEX_ERROR = new Error(
  "Reconnecting... 1/5 (unexpected status 403 Forbidden: forbidden: virtual key 'temporal-deps-summary' is not permitted to use model 'gpt-6-sol', url: http://llm-gateway:7480/openai/v1/responses)",
);

async function failureOf(error: Error): Promise<unknown> {
  try {
    await failOnGatewayDenial(() => Promise.reject(error));
  } catch (error_: unknown) {
    return error_;
  }
  throw new Error("expected a failure");
}

describe("failOnGatewayDenial", () => {
  test("ends the Activity and names the workload and the model", async () => {
    const failure = await failureOf(
      agentTurnExecutionError({
        provider: "codex",
        cause: CODEX_ERROR,
        generationStarted: true,
        possiblyAppliedEffects: false,
        messagePrefix: "Codex Agent SDK run failed",
      }),
    );
    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure).toMatchObject({
      nonRetryable: true,
      type: "LlmGatewayModelDenied",
    });
    expect(String(failure)).toContain(
      'LLM gateway key "temporal-deps-summary" does not allow model "gpt-6-sol"',
    );
    expect(isAuthOrQuotaFailure(CODEX_ERROR)).toBe(true);
  });

  test("leaves every other failure as it was", async () => {
    const other = new Error("403 Forbidden");
    expect(await failureOf(other)).toBe(other);
    const rateLimited = new Error(
      'unexpected status 429 Too Many Requests: {"error":{"code":"rate_limited","message":"rate limited: RPM limit (60/min) exceeded for key \'temporal\'"}}',
    );
    expect(await failureOf(rateLimited)).toBe(rateLimited);
    const final = ApplicationFailure.nonRetryable("done", "Typed", CODEX_ERROR);
    expect(await failureOf(final)).toBe(final);
  });

  test("ends the Activity as ProviderBudgetDeferred when llm-gateway rejects with budget_exceeded", async () => {
    const budgetError = new Error(
      "Reconnecting... 1/5 (unexpected status 429 Too Many Requests: budget exceeded: daily budget hard limit ($10.0000) reached for key 'temporal-deps-summary' (spent $10.0500), url: http://llm-gateway:7480/openai/v1/responses)",
    );
    const turnError = agentTurnExecutionError({
      provider: "codex",
      cause: budgetError,
      generationStarted: true,
      possiblyAppliedEffects: false,
      messagePrefix: "Codex Agent SDK run failed",
    });
    expect(turnError.authOrQuotaFailure).toBe(true);
    expect(isAuthOrQuotaFailure(budgetError)).toBe(true);

    const failure = await failureOf(turnError);
    expect(failure).toBeInstanceOf(ApplicationFailure);
    expect(failure).toMatchObject({
      nonRetryable: true,
      type: "ProviderBudgetDeferred",
    });
    expect(String(failure)).toContain("budget_exceeded");
    expect(String(failure)).toContain("temporal-deps-summary");
  });
});
