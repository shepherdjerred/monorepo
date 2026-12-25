import type * as Timers from "node:timers/promises";
import { setTimeout as delay } from "node:timers/promises";
import { afterEach, beforeEach, describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { withLeaseLoss } from "#lib/delivery/model/effect-signal.ts";
import { forumDetail } from "#lib/delivery/model/forum-testing.ts";
import { artifact } from "#lib/delivery/model/testing.ts";
import type * as Activity from "@temporalio/activity";
import type * as Argocd from "#activities/delivery/argocd.ts";
import type * as Stages from "./stages.ts";

const calls = vi.hoisted(() => {
  const stages: { status: string; receipt: unknown }[] = [];
  const preflight: string[] = [];
  return { stages, preflight, preflights: 0 };
});
vi.mock("node:timers/promises", async (original) => ({
  ...(await original<typeof Timers>()),
  setTimeout: vi.fn(),
}));
vi.mock("@temporalio/activity", async (importOriginal) => {
  const { mockActivityModule } =
    await import("#lib/delivery/model/step-testing.ts");
  return await mockActivityModule(importOriginal<typeof Activity>);
});
vi.mock("./forum-bundle.ts", () => ({
  forumBaselineFence: () => Promise.resolve(),
}));
vi.mock("./oci-chart.ts", async () => {
  const { frozenOciChart } =
    await import("#lib/delivery/model/step-testing.ts");
  return frozenOciChart;
});
vi.mock("./stages.ts", async (importOriginal) => ({
  ...(await importOriginal<typeof Stages>()),
  recordStage: (
    _current: unknown,
    _key: string,
    status: string,
    receipt: unknown,
  ) => {
    calls.stages.push({ status, receipt });
    return Promise.resolve();
  },
}));
vi.mock("#activities/delivery/argocd.ts", async (importOriginal) => {
  const original = await importOriginal<typeof Argocd>();
  return {
    ...original,
    runGuardedArgoCommand: () => {
      calls.preflights++;
      const stderr = calls.preflight.shift();
      return stderr === undefined
        ? Promise.resolve()
        : Promise.reject(
            new original.GuardedArgoCommandError(
              "assert-apply-safe",
              1,
              stderr,
            ),
          );
    },
  };
});

const { applySafety } = await import("./kubernetes.ts");
const { renderApplication } =
  await import("#lib/delivery/model/application.ts");

const { current, recipe } = forumDetail(
  [],
  artifact({
    id: "chart/forum",
    component: "chart:storm-forum",
    kind: "chart",
    uri: "oci://registry.example/storm-forum",
    version: "1.0.1",
    character: "b",
  }),
);
const rendered = renderApplication(current, recipe);
const PRIOR_SOURCE = { chart: "storm-forum", targetRevision: "1.0.0" };

type Fault =
  | "timeout"
  | "timeout-after-landing"
  | "conflict"
  | "gateway"
  | "bad-request";

const ApplicationSchema = z.object({
  metadata: z.looseObject({ resourceVersion: z.string().default("") }),
  spec: z.record(z.string(), z.unknown()),
  status: z.unknown().optional(),
});
type Application = z.infer<typeof ApplicationSchema>;

/** An Argo API server holding one Application, failing writes as scripted. */
const argo: {
  app: Application | null;
  faults: Fault[];
  writes: number;
  /** Another writer's change, applied with the next failed write. */
  interloper: Application["spec"] | undefined;
} = { app: null, faults: [], writes: 0, interloper: undefined };

function priorApplication(): Application {
  return {
    metadata: { ...rendered.body.metadata, resourceVersion: "7" },
    spec: { ...rendered.body.spec, source: PRIOR_SOURCE },
    status: { history: [{ id: 5, source: PRIOR_SOURCE }] },
  };
}

function store(body: unknown) {
  const written = ApplicationSchema.parse(JSON.parse(z.string().parse(body)));
  // Argo omits an empty ignoreDifferences from what it serves.
  const { ignoreDifferences: _omitted, ...spec } = written.spec;
  const version = Number(argo.app?.metadata.resourceVersion ?? "0") + 1;
  argo.app = {
    metadata: { ...written.metadata, resourceVersion: version.toString() },
    spec,
    ...(argo.app?.status === undefined ? {} : { status: argo.app.status }),
  };
}

function fakeFetch(_url: unknown, init: RequestInit): Promise<Response> {
  if (init.method === "GET")
    return Promise.resolve(
      argo.app === null
        ? new Response(null, { status: 404 })
        : Response.json(argo.app),
    );
  argo.writes++;
  const fault = argo.faults.shift();
  if (fault !== undefined && argo.interloper !== undefined && argo.app !== null)
    argo.app = { ...argo.app, spec: argo.interloper };
  if (fault === "gateway")
    return Promise.resolve(new Response(null, { status: 503 }));
  if (fault === "bad-request")
    return Promise.resolve(new Response(null, { status: 400 }));
  if (fault === "conflict") {
    // A controller status update moved the resourceVersion.
    if (argo.app !== null) argo.app.metadata.resourceVersion += "1";
    return Promise.resolve(new Response(null, { status: 409 }));
  }
  if (fault !== "timeout") store(init.body);
  if (fault !== undefined)
    return Promise.reject(
      new DOMException("The operation timed out.", "TimeoutError"),
    );
  return Promise.resolve(Response.json(argo.app));
}

const wait = vi.mocked(delay);
const run = () => applySafety(current, recipe, "step-apply-safety");
const statuses = () => calls.stages.map(({ status }) => status);
const waits = () => wait.mock.calls.map(([milliseconds]) => milliseconds);

beforeEach(() => {
  vi.stubEnv("ARGOCD_SERVER_URL", "https://argo.example");
  vi.stubEnv("ARGOCD_TOKEN", "test-token");
  vi.stubGlobal("fetch", vi.fn(fakeFetch));
  wait.mockImplementation(() => Promise.resolve(undefined));
  argo.app = priorApplication();
  argo.faults = [];
  argo.writes = 0;
  argo.interloper = undefined;
  calls.stages = [];
  calls.preflight = [];
  calls.preflights = 0;
});
afterEach(() => {
  wait.mockReset();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

describe("a transient Application write failure (AI-2261, AI-2008)", () => {
  test.each(["timeout", "conflict", "gateway"] as const)(
    "%s then success writes again and settles succeeded",
    async (fault) => {
      argo.faults = [fault];
      await run();
      expect(argo.writes).toBe(2);
      expect(waits()).toEqual([5000]);
      expect(statuses()).toEqual(["running", "succeeded"]);
    },
  );

  test.each([
    ["an update", priorApplication()],
    ["a create", null],
  ])("does not repeat %s whose answer was lost", async (_name, app) => {
    argo.app = app;
    argo.faults = ["timeout-after-landing"];
    await run();
    expect(argo.writes).toBe(1);
    expect(statuses()).toEqual(["running", "succeeded"]);
  });

  test("accepts a write that landed on the last attempt", async () => {
    argo.faults = ["timeout", "timeout", "timeout-after-landing"];
    await run();
    expect(argo.writes).toBe(3);
    expect(statuses()).toEqual(["running", "succeeded"]);
  });

  test("a persistent timeout ends as unavailable, not as a refusal", async () => {
    argo.faults = ["timeout", "timeout", "timeout"];
    await expect(run()).rejects.toMatchObject({
      type: "DeliveryArgoUnavailable",
      message: expect.stringContaining("ArgoCD was unavailable"),
    });
    expect(argo.writes).toBe(3);
    expect(waits()).toEqual([5000, 20_000]);
    expect(statuses()).toEqual(["running", "failed"]);
    expect(calls.stages[1]?.receipt).toMatchObject({
      message: expect.stringContaining("ArgoCD unavailable before sync"),
    });
    expect(calls.preflights).toBe(0);
  });

  test("does not overwrite a spec another writer changed", async () => {
    const foreign = { source: { chart: "other", targetRevision: "9.9.9" } };
    argo.faults = ["timeout"];
    argo.interloper = foreign;
    await expect(run()).rejects.toThrow("changed by another writer");
    expect(argo.writes).toBe(1);
    expect(argo.app?.spec).toEqual(foreign);
    expect(statuses()).toEqual(["running"]);
  });

  test("a rejected write is a refusal at once", async () => {
    argo.faults = ["bad-request"];
    await expect(run()).rejects.toMatchObject({
      type: "DeliveryApplySafetyRefused",
      nonRetryable: true,
    });
    expect(argo.writes).toBe(1);
    expect(waits()).toEqual([]);
  });

  test("cancellation during backoff stops without another write", async () => {
    const timers = await vi.importActual<typeof Timers>("node:timers/promises");
    const waiting = Promise.withResolvers<undefined>();
    wait.mockImplementation((milliseconds, value, options) => {
      waiting.resolve(undefined);
      return timers.setTimeout(milliseconds, value, options);
    });
    argo.faults = ["timeout"];
    const lost = new AbortController();
    const outcome = expect(
      withLeaseLoss(lost.signal, run),
    ).rejects.toMatchObject({ name: "AbortError" });
    await waiting.promise;
    lost.abort();
    await outcome;
    expect(argo.writes).toBe(1);
    expect(statuses()).toEqual(["running"]);
  });
});

const TIMED_OUT = "TimeoutError: The operation timed out.";

describe("a transient apply-safety preflight failure", () => {
  test.each([
    TIMED_OUT,
    'error: The socket connection was closed unexpectedly.\n code: "ECONNRESET"',
    "Could not inspect apply safety for storm-forum: HTTP 502 Bad Gateway",
  ])("runs the check again after %s", async (stderr) => {
    calls.preflight = [stderr];
    await run();
    expect(calls.preflights).toBe(2);
    expect(argo.writes).toBe(1);
    expect(statuses()).toEqual(["running", "succeeded"]);
  });

  test("undoes the write and reports unavailable once retries run out", async () => {
    calls.preflight = [TIMED_OUT, TIMED_OUT, TIMED_OUT];
    await expect(run()).rejects.toMatchObject({
      type: "DeliveryArgoUnavailable",
    });
    expect(calls.preflights).toBe(3);
    expect(argo.app?.spec).toMatchObject({ source: PRIOR_SOURCE });
    expect(statuses()).toEqual(["running", "failed"]);
  });

  test("a safety finding is refused at once, even one naming a timeout", async () => {
    calls.preflight = [
      `Refusing storm-forum sync because the read-only apply-safety preflight found:\n- ComparisonError: ${TIMED_OUT}`,
    ];
    await expect(run()).rejects.toMatchObject({
      type: "DeliveryApplySafetyRefused",
    });
    expect(calls.preflights).toBe(1);
    expect(waits()).toEqual([]);
  });
});
