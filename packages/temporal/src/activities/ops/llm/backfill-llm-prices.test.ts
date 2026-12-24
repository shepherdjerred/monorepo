import { MockActivityEnvironment } from "@temporalio/testing";
import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { llmPriceBackfillActivities } from "./backfill-llm-prices.ts";

const page = {
  dry_run: false,
  scanned: 2,
  priced: 1,
  api_usd: 0.5,
  subscription_equivalent_usd: 0,
  models: [],
  budgets: [],
  next: null,
};

const requests: Request[] = [];
let status = 200;

beforeEach(() => {
  requests.length = 0;
  status = 200;
  vi.stubEnv("LLM_GATEWAY_URL", "http://gateway.test");
  vi.stubEnv("LLM_GATEWAY_BATCH_RECONCILE_TOKEN", "test-token");
  vi.stubGlobal("fetch", (input: URL, init: RequestInit) => {
    requests.push(new Request(input.href, init));
    return Promise.resolve(Response.json(page, { status }));
  });
});

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function run(): Promise<unknown> {
  return new MockActivityEnvironment().run(
    llmPriceBackfillActivities.backfillLlmPricesPage,
    null,
  );
}

test("asks for a live page with the scoped token", async () => {
  await expect(run()).resolves.toMatchObject({ priced: 1, next: null });
  expect(requests).toHaveLength(1);
  const [request] = requests;
  expect(request?.url).toBe("http://gateway.test/internal/v1/spend/backfill");
  expect(request?.headers.get("authorization")).toBe("Bearer test-token");
  expect(await request?.json()).toEqual({ dry_run: false, after: null });
});

test("does not retry a refused token", async () => {
  status = 401;
  await expect(run()).rejects.toMatchObject({
    nonRetryable: true,
    type: "LlmPriceBackfillAuthorization",
  });
});
