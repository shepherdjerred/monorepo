import { ApplicationFailure } from "@temporalio/common";
import { describe, expect, it } from "vitest";
import { testEngineSummaryActivities } from "./summary-backfill.ts";

const env = {
  TEST_ENGINE_INGEST_URL: "http://test-engine.internal:7420/",
  TEST_ENGINE_INGEST_TOKEN: "test-token",
};
const answer = (response: Response) => ({
  env,
  fetchFn: () => Promise.resolve(response),
});

describe("Test Engine summary activities", () => {
  it("sends each step with the upload token", async () => {
    const requests: { url: string; auth: string | null; body: unknown }[] = [];
    const result = await testEngineSummaryActivities.countTestEngineRuns(25, {
      env,
      fetchFn: (url, init) => {
        requests.push({
          url,
          auth: new Headers(init.headers).get("authorization"),
          body: init.body,
        });
        return Promise.resolve(Response.json({ counted: 25, remaining: 3 }));
      },
    });
    expect(result).toEqual({ counted: 25, remaining: 3 });
    expect(requests).toEqual([
      {
        url: "http://test-engine.internal:7420/api/maintenance/summaries/count-runs",
        auth: "Bearer test-token",
        body: '{"limit":25}',
      },
    ]);
  });

  it("gives up on a rejected request, and lets a server error be retried", async () => {
    await expect(
      testEngineSummaryActivities.compareTestEngineDay(
        "2026-12-10",
        answer(new Response("", { status: 401 })),
      ),
    ).rejects.toMatchObject({ nonRetryable: true });
    const failure: unknown = await testEngineSummaryActivities
      .compareTestEngineDay(
        "2026-12-10",
        answer(new Response("", { status: 503 })),
      )
      .catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(Error);
    expect(failure).not.toBeInstanceOf(ApplicationFailure);
  });

  it("names a missing setting without calling Test Engine", async () => {
    await expect(
      testEngineSummaryActivities.listTestEngineDays({ env: {} }),
    ).rejects.toMatchObject({
      nonRetryable: true,
      message: expect.stringContaining("TEST_ENGINE_INGEST_URL"),
    });
  });
});
