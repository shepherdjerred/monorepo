import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, test } from "vitest";
import { agentTurnExecutionError, isAuthOrQuotaFailure } from "./errors.ts";
import { failOnGatewayDenial } from "./gateway-denial-interceptor.ts";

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
    const final = ApplicationFailure.nonRetryable("done", "Typed", CODEX_ERROR);
    expect(await failureOf(final)).toBe(final);
  });
});
