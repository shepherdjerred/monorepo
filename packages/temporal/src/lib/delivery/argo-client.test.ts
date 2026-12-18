import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { z } from "zod";
import {
  argoApplicationRequest,
  createArgoApplication,
  deleteArgoApplication,
  DELIVERY_ENVIRONMENT_ANNOTATION,
  getArgoApplication,
  setArgoSelfHeal,
  updateArgoApplication,
} from "./argo-client.ts";

// The real pause between reads; tests that inject their own never reach it.
const pause = vi.hoisted(() => vi.fn().mockResolvedValue(undefined));
vi.mock("node:timers/promises", () => ({ setTimeout: pause }));

const environmentId = "arcade/prod";
function application(overrides: Record<string, unknown> = {}) {
  return {
    metadata: {
      name: "arcade",
      resourceVersion: "41",
      annotations: { [DELIVERY_ENVIRONMENT_ANNOTATION]: environmentId },
    },
    spec: {
      project: "workloads",
      source: {
        repoURL: "https://chartmuseum.tailnet-1a49.ts.net",
        chart: "arcade",
        targetRevision: "1.2.3",
        helm: { parameters: [{ name: "image", value: "x@sha256:abc" }] },
      },
      destination: {
        server: "https://kubernetes.default.svc",
        namespace: "arcade",
      },
      syncPolicy: { automated: { enabled: false } },
    },
    ...overrides,
  };
}

type Call = { method: string; url: string; body: unknown };
function transport(respond: (call: Call) => Response | Promise<Response>) {
  const calls: Call[] = [];
  const fetch = vi.fn(async (input: URL, init: RequestInit) => {
    const call = {
      method: init.method ?? "GET",
      url: input.toString(),
      body:
        typeof init.body === "string"
          ? z.unknown().parse(JSON.parse(init.body))
          : null,
    };
    calls.push(call);
    return await respond(call);
  });
  return { fetch, calls };
}

beforeEach(() => {
  Bun.env["ARGOCD_SERVER_URL"] = "https://argocd.example.test";
  Bun.env["ARGOCD_TOKEN"] = "test-token";
});
afterEach(() => {
  Reflect.deleteProperty(Bun.env, "ARGOCD_SERVER_URL");
  Reflect.deleteProperty(Bun.env, "ARGOCD_TOKEN");
});

describe("getArgoApplication", () => {
  it("returns null on 404 and the object otherwise", async () => {
    const missing = transport(() => new Response("", { status: 404 }));
    expect(await getArgoApplication("arcade", missing)).toBeNull();
    expect(missing.calls[0]).toMatchObject({
      method: "GET",
      url: "https://argocd.example.test/api/v1/applications/arcade",
    });
    const found = transport(() => Response.json(application()));
    expect(await getArgoApplication("arcade", found)).toEqual(application());
    const broken = transport(() => new Response("", { status: 500 }));
    await expect(getArgoApplication("arcade", broken)).rejects.toThrow(
      "HTTP 500",
    );
    expect(broken.calls).toHaveLength(3);
  });

  it("names the project so Argo reports an absent Application as 404, not 403", async () => {
    const missing = transport(() => new Response("", { status: 404 }));
    expect(
      await getArgoApplication("arcade", { ...missing, project: "workloads" }),
    ).toBeNull();
    expect(missing.calls[0]?.url).toBe(
      "https://argocd.example.test/api/v1/applications/arcade?project=workloads",
    );
  });
});

/** GETs answer with `failures` in order, then succeed; every pause is recorded. */
function flaky(failures: (() => Response)[]) {
  const pauses: number[] = [];
  const sent = transport(({ method, body }) => {
    const failure = method === "GET" ? failures.shift() : undefined;
    if (failure !== undefined) return failure();
    return method === "GET"
      ? Response.json(application())
      : Response.json(body);
  });
  return {
    ...sent,
    pause: async (milliseconds: number) => {
      pauses.push(milliseconds);
    },
    pauses,
  };
}
function timedOut(): never {
  throw new DOMException("The operation timed out.", "TimeoutError");
}

// INC-147: Argo's API server held a read for 32 seconds on a stalled
// Kubernetes discovery call while the apiserver itself was healthy, and the
// deployment failed its pre-write preflight on that one read.
describe("transient read failures", () => {
  it("reads again after a timeout, a lost connection or a transient answer", async () => {
    const reads = flaky([timedOut, () => new Response("", { status: 503 })]);
    expect(await getArgoApplication("arcade", reads)).toEqual(application());
    expect(reads.calls.map((call) => call.method)).toEqual([
      "GET",
      "GET",
      "GET",
    ]);
    expect(reads.pauses).toEqual([2000, 5000]);
    const reset = flaky([
      () => {
        throw new TypeError("fetch failed");
      },
    ]);
    expect(await getArgoApplication("arcade", reset)).toEqual(application());
    expect(reset.calls).toHaveLength(2);
  });

  it("stops after three reads and never repeats a request-shaped answer", async () => {
    const stalled = flaky([timedOut, timedOut, timedOut]);
    await expect(getArgoApplication("arcade", stalled)).rejects.toThrow(
      "The operation timed out.",
    );
    expect(stalled.calls).toHaveLength(3);
    for (const status of [400, 401, 403, 409]) {
      const refused = flaky([() => new Response("", { status })]);
      await expect(getArgoApplication("arcade", refused)).rejects.toThrow(
        `HTTP ${status.toString()}`,
      );
      expect(refused.calls).toHaveLength(1);
    }
  });

  it("never repeats a read the caller canceled", async () => {
    const cancellation = new AbortController();
    const reads = flaky([
      () => {
        cancellation.abort(new Error("lease lost"));
        throw new DOMException("This operation was aborted", "AbortError");
      },
    ]);
    await expect(
      getArgoApplication("arcade", { ...reads, signal: cancellation.signal }),
    ).rejects.toThrow("This operation was aborted");
    expect(reads.calls).toHaveLength(1);
  });

  it("retries the read before a write but sends the write exactly once", async () => {
    const lostWrite = flaky([timedOut]);
    const fetch = vi.fn(async (input: URL, init: RequestInit) => {
      if (init.method === "PUT") throw new TypeError("fetch failed");
      return await lostWrite.fetch(input, init);
    });
    await expect(
      updateArgoApplication(
        "arcade",
        application(),
        { environmentId },
        { fetch, pause: lostWrite.pause },
      ),
    ).rejects.toThrow("fetch failed");
    expect(fetch.mock.calls.map(([, init]) => init.method)).toEqual([
      "GET",
      "GET",
      "PUT",
    ]);
    const answered = flaky([]);
    const failedWrite = vi.fn(async (input: URL, init: RequestInit) =>
      init.method === "PUT"
        ? new Response("", { status: 503 })
        : await answered.fetch(input, init),
    );
    await expect(
      updateArgoApplication(
        "arcade",
        application(),
        { environmentId },
        { fetch: failedWrite, pause: answered.pause },
      ),
    ).rejects.toThrow("HTTP 503");
    expect(failedWrite).toHaveBeenCalledTimes(2);
    expect(answered.pauses).toEqual([]);
  });
});

describe("argoApplicationRequest", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("reads a resource again after a timeout but sends a patch once", async () => {
    const methods: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (_input, init) => {
      methods.push(init?.method ?? "GET");
      if (methods.length === 1)
        throw new DOMException("The operation timed out.", "TimeoutError");
      if (init?.method === "PATCH") throw new TypeError("fetch failed");
      return Response.json({ items: [] });
    });
    expect(
      await argoApplicationRequest("temporal-workers/resource?kind=Deployment"),
    ).toEqual({ items: [] });
    expect(pause).toHaveBeenCalledWith(2000, undefined, {});
    await expect(
      argoApplicationRequest("temporal-workers", { patch: "[]" }),
    ).rejects.toThrow("fetch failed");
    expect(methods).toEqual(["GET", "GET", "PATCH"]);
  });
});

describe("createArgoApplication", () => {
  it("posts the full body without upsert and refuses unowned bodies", async () => {
    const created = transport(({ body }) => Response.json(body));
    const { resourceVersion: _version, ...metadata } = application().metadata;
    const body = { ...application(), metadata };
    await createArgoApplication(body, created);
    expect(created.calls[0]).toMatchObject({
      method: "POST",
      url: "https://argocd.example.test/api/v1/applications?upsert=false",
      body,
    });
    await expect(
      createArgoApplication(
        { ...body, metadata: { name: "arcade", annotations: {} } },
        created,
      ),
    ).rejects.toThrow("ownership annotation");
    const conflict = transport(() => new Response("", { status: 409 }));
    await expect(createArgoApplication(body, conflict)).rejects.toThrow(
      "already exists",
    );
  });
});

describe("updateArgoApplication", () => {
  it("replaces the body only under the observed resourceVersion and ownership", async () => {
    const current = application();
    const { fetch, calls } = transport(({ method, body }) =>
      method === "GET" ? Response.json(current) : Response.json(body),
    );
    const desired = application({
      spec: { ...application().spec, project: "changed" },
    });
    await updateArgoApplication(
      "arcade",
      desired,
      { environmentId },
      { fetch },
    );
    expect(calls.map((call) => call.method)).toEqual(["GET", "PUT"]);
    expect(calls[1]).toMatchObject({
      url: "https://argocd.example.test/api/v1/applications/arcade",
      body: desired,
    });
  });
  it("refuses a stale resourceVersion, a foreign owner, a body dropping ownership and a 409", async () => {
    const stale = transport(() => Response.json(application()));
    await expect(
      updateArgoApplication(
        "arcade",
        application({
          metadata: { ...application().metadata, resourceVersion: "40" },
        }),
        { environmentId },
        stale,
      ),
    ).rejects.toThrow("changed since it was read");
    const foreign = transport(() =>
      Response.json(
        application({
          metadata: {
            ...application().metadata,
            annotations: { [DELIVERY_ENVIRONMENT_ANNOTATION]: "arcade/beta" },
          },
        }),
      ),
    );
    await expect(
      updateArgoApplication(
        "arcade",
        application(),
        { environmentId },
        foreign,
      ),
    ).rejects.toThrow("not owned by Delivery environment arcade/prod");
    const dropping = transport(() => Response.json(application()));
    await expect(
      updateArgoApplication(
        "arcade",
        application({
          metadata: { ...application().metadata, annotations: {} },
        }),
        { environmentId },
        dropping,
      ),
    ).rejects.toThrow("keep Delivery's environment ownership annotation");
    const raced = transport(({ method }) =>
      method === "GET"
        ? Response.json(application())
        : new Response("", { status: 409 }),
    );
    await expect(
      updateArgoApplication("arcade", application(), { environmentId }, raced),
    ).rejects.toThrow("changed concurrently");
    const absent = transport(() => new Response("", { status: 404 }));
    await expect(
      updateArgoApplication("arcade", application(), { environmentId }, absent),
    ).rejects.toThrow("does not exist");
  });
});

describe("deleteArgoApplication", () => {
  it("deletes an owned Application with the lifecycle policy and treats absence as already deleted", async () => {
    const owned = transport(({ method }) =>
      method === "GET" ? Response.json(application()) : Response.json({}),
    );
    expect(
      await deleteArgoApplication(
        "arcade",
        { environmentId, cascade: true },
        owned,
      ),
    ).toEqual({ deleted: true });
    expect(owned.calls[1]).toMatchObject({
      method: "DELETE",
      url: "https://argocd.example.test/api/v1/applications/arcade?cascade=true&propagationPolicy=foreground",
    });
    const retained = transport(({ method }) =>
      method === "GET" ? Response.json(application()) : Response.json({}),
    );
    await deleteArgoApplication(
      "arcade",
      { environmentId, cascade: false },
      retained,
    );
    expect(retained.calls[1]?.url).toContain(
      "cascade=false&propagationPolicy=orphan",
    );
    const absent = transport(() => new Response("", { status: 404 }));
    expect(
      await deleteArgoApplication(
        "arcade",
        { environmentId, cascade: true },
        absent,
      ),
    ).toEqual({ deleted: false });
    const foreign = transport(() =>
      Response.json(
        application({
          metadata: { ...application().metadata, annotations: {} },
        }),
      ),
    );
    await expect(
      deleteArgoApplication(
        "arcade",
        { environmentId, cascade: true },
        foreign,
      ),
    ).rejects.toThrow("not owned");
  });
});

describe("setArgoSelfHeal", () => {
  it("enables self-heal without prune only on the accepted exact source", async () => {
    const current = application();
    const { fetch, calls } = transport(({ method, body }) => {
      if (method === "GET") return Response.json(current);
      const patch = z
        .array(z.unknown())
        .parse(JSON.parse(z.object({ patch: z.string() }).parse(body).patch));
      expect(patch).toEqual([
        { op: "test", path: "/metadata/resourceVersion", value: "41" },
        {
          op: "test",
          path: "/metadata/annotations/delivery.shepherdjerred.com~1environment",
          value: environmentId,
        },
        {
          op: "add",
          path: "/spec/syncPolicy/automated",
          value: { enabled: true, selfHeal: true, prune: false },
        },
      ]);
      return Response.json(
        application({
          metadata: { ...current.metadata, resourceVersion: "42" },
        }),
      );
    });
    expect(
      await setArgoSelfHeal(
        "arcade",
        { environmentId, expectedSource: structuredClone(current.spec.source) },
        { fetch },
      ),
    ).toEqual({ resourceVersion: "42" });
    expect(calls.map((call) => call.method)).toEqual(["GET", "PATCH"]);
  });
  it("adds the whole syncPolicy when the body has none", async () => {
    const { syncPolicy: _policy, ...spec } = application().spec;
    const bare = { ...application(), spec };
    const { fetch } = transport(({ method, body }) => {
      if (method === "GET") return Response.json(bare);
      const patch = z
        .array(z.object({ op: z.string(), path: z.string() }).loose())
        .parse(JSON.parse(z.object({ patch: z.string() }).parse(body).patch));
      expect(patch[2]).toMatchObject({ op: "add", path: "/spec/syncPolicy" });
      return Response.json(bare);
    });
    await setArgoSelfHeal(
      "arcade",
      { environmentId, expectedSource: bare.spec.source },
      { fetch },
    );
  });
  it("refuses a drifted source, a foreign owner and a lost CAS", async () => {
    const drifted = transport(() => Response.json(application()));
    await expect(
      setArgoSelfHeal(
        "arcade",
        {
          environmentId,
          expectedSource: { ...application().spec.source, targetRevision: "9" },
        },
        drifted,
      ),
    ).rejects.toThrow("differs from the accepted exact source");
    expect(drifted.calls).toHaveLength(1);
    const foreign = transport(() =>
      Response.json(
        application({
          metadata: { ...application().metadata, annotations: {} },
        }),
      ),
    );
    await expect(
      setArgoSelfHeal(
        "arcade",
        { environmentId, expectedSource: application().spec.source },
        foreign,
      ),
    ).rejects.toThrow("not owned");
    const raced = transport(({ method }) =>
      method === "GET"
        ? Response.json(application())
        : new Response("", { status: 409 }),
    );
    await expect(
      setArgoSelfHeal(
        "arcade",
        { environmentId, expectedSource: application().spec.source },
        raced,
      ),
    ).rejects.toThrow("changed concurrently");
  });
});
