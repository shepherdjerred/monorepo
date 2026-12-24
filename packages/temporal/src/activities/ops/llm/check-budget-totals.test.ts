import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import {
  llmBudgetTotalsActivities,
  llmBudgetTotalsMismatches,
} from "./check-budget-totals.ts";

const requests: Request[] = [];
let different = 0;

beforeEach(() => {
  requests.length = 0;
  llmBudgetTotalsMismatches.reset();
  vi.stubEnv("LLM_GATEWAY_URL", "http://gateway.test");
  vi.stubEnv("LLM_GATEWAY_BATCH_RECONCILE_TOKEN", "test-token");
  vi.stubGlobal("fetch", (input: URL, init: RequestInit) => {
    requests.push(new Request(input.href, init));
    return Promise.resolve(
      Response.json({ checked: 9, different, examples: [] }),
    );
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

async function mismatches(): Promise<number | undefined> {
  const metric = await llmBudgetTotalsMismatches.get();
  return metric.values[0]?.value;
}

test("counts only totals that differ", async () => {
  expect(await mismatches()).toBe(0);
  for (const [found, counted] of [
    [0, 0],
    [2, 2],
    [1, 3],
  ] as const) {
    different = found;
    await expect(
      new MockActivityEnvironment().run(
        llmBudgetTotalsActivities.checkLlmBudgetTotals,
      ),
    ).resolves.toEqual({ checked: 9, different: found });
    expect(await mismatches()).toBe(counted);
  }
  const [request] = requests;
  expect(request?.method).toBe("POST");
  expect(request?.url).toBe(
    "http://gateway.test/internal/v1/budgets/totals-check",
  );
  expect(request?.headers.get("authorization")).toBe("Bearer test-token");
});
