import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { z } from "zod";
import { MockActivityEnvironment } from "@temporalio/testing";
import type * as Job from "#lib/delivery/job.ts";
import {
  EXECUTOR_CAPABILITIES_HEADER,
  PROVES_SOURCE_ACCEPTANCE,
} from "@shepherdjerred/delivery/model-contract";
import { scoutPromotion } from "#lib/delivery/workers/model-worker-fixture.ts";

/**
 * M2: the executor tells Delivery it can prove a promotion whose source moved
 * forward, then freezes the source acceptance Delivery names into the
 * worker preflight Job.
 */
const jobs = vi.hoisted(() => {
  const inputs: unknown[] = [];
  return { inputs };
});
vi.mock("#lib/delivery/job.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Job>()),
  runDeliveryJob: (request: { input: unknown }) => {
    jobs.inputs.push(request.input);
    return Promise.reject(new Error("stop after the request"));
  },
}));

const { prepareDelivery } = await import("./execute.ts");
const { prepareDeliveryWorker } = await import("./workers/worker-rollout.ts");

function inActivity<T>(activity: (id: string) => Promise<T>, id: string) {
  return new MockActivityEnvironment().run(activity, id);
}

const requests: { path: string; headers: Headers }[] = [];

function serve(answer: (path: string) => Response) {
  vi.stubGlobal("fetch", (url: URL, init: RequestInit) => {
    const path = decodeURIComponent(url.pathname).replace("/api/v1/", "");
    requests.push({ path, headers: new Headers(init.headers) });
    return Promise.resolve(answer(path));
  });
}

beforeEach(() => {
  vi.stubEnv("DELIVERY_API_URL", "https://delivery.example");
  vi.stubEnv("DELIVERY_EXECUTOR_TOKEN", "fixture-executor-token");
  vi.stubEnv("GIT_SHA", "c".repeat(40));
});
afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  requests.length = 0;
  jobs.inputs.length = 0;
});

test("the claim names the capability to prove a source acceptance", async () => {
  const { detail } = scoutPromotion();
  serve((path) =>
    path.endsWith("/claim")
      ? Response.json(
          {
            error: { code: "BUSY", message: "queued", requestId: "request-1" },
          },
          { status: 409 },
        )
      : Response.json(detail),
  );
  expect(await inActivity(prepareDelivery, detail.deployment.id)).toEqual({
    status: "waiting",
  });
  const claim = requests.find(({ path }) => path.endsWith("/claim"));
  expect(claim?.headers.get(EXECUTOR_CAPABILITIES_HEADER)).toBe(
    PROVES_SOURCE_ACCEPTANCE,
  );
});

test.each([true, false])(
  "the preflight Job carries the source acceptance only when Delivery names one (%s)",
  async (named) => {
    const { detail, promoted } = scoutPromotion();
    serve((path) =>
      Response.json(
        path === `deployments/${promoted.deployment.id}`
          ? promoted
          : {
              ...detail,
              promotedAcceptanceId: named ? promoted.deployment.id : null,
            },
      ),
    );
    await expect(
      inActivity(prepareDeliveryWorker, detail.deployment.id),
    ).rejects.toThrow("stop after the request");
    const [input] = z
      .array(
        z.object({
          promoted: z
            .object({ deployment: z.object({ id: z.string() }) })
            .optional(),
        }),
      )
      .parse(jobs.inputs);
    expect(input?.promoted?.deployment.id).toBe(
      named ? promoted.deployment.id : undefined,
    );
  },
);
