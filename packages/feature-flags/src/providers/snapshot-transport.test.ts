import { fetchRequestHandler } from "@trpc/server/adapters/fetch";
import { afterEach, describe, expect, test, vi } from "vitest";
import type { FlagValue } from "@shepherdjerred/feature-flags/evaluate.ts";
import { isAbsent } from "@shepherdjerred/feature-flags/flag-result.ts";
import {
  flagsEvaluationRouter,
  type FlagsSnapshotRead,
} from "@shepherdjerred/feature-flags/flags-evaluation-router.ts";
import {
  initFeatureFlags,
  isEnabled,
  refreshFlagSnapshot,
  shutdownFeatureFlags,
} from "@shepherdjerred/feature-flags/index.ts";
import { FlagsProvider } from "@shepherdjerred/feature-flags/providers/flags.ts";
import {
  SnapshotContractError,
  SnapshotUnavailableError,
} from "@shepherdjerred/feature-flags/providers/snapshot-refresh.ts";

const URL_BASE = "http://flags.invalid:7361";
const DEPLOYMENT = "scout/prod";

function requestOf(
  input: string | URL | Request,
  init: RequestInit | undefined,
): Request {
  return input instanceof Request
    ? new Request(input, init)
    : new Request(input.toString(), init);
}

function booleanFlag(enabled: boolean): FlagValue {
  return {
    type: "boolean",
    key: "ai_reports_enabled",
    default: enabled,
    rollouts: [],
  };
}

/**
 * A Flags evaluation listener in miniature: REST snapshot with ETag and the
 * real tRPC evaluation router over one in-memory document.
 */
function fakeFlags() {
  const requests: { readonly url: URL; readonly headers: Headers }[] = [];
  const state = {
    online: true,
    revision: 3,
    flags: [booleanFlag(true)],
    requests,
  };
  const read = (
    deployment: string,
    known: number | undefined,
  ): FlagsSnapshotRead => {
    if (deployment !== DEPLOYMENT) return { kind: "unknown-deployment" };
    if (known === state.revision) {
      return { kind: "not-modified", revision: state.revision };
    }
    return {
      kind: "snapshot",
      deployment,
      revision: state.revision,
      flags: state.flags,
    };
  };
  const handle = async (request: Request): Promise<Response> => {
    const url = new URL(request.url);
    state.requests.push({ url, headers: request.headers });
    if (!state.online) throw new TypeError("connect ECONNREFUSED");
    if (url.pathname.startsWith("/trpc/")) {
      return fetchRequestHandler({
        endpoint: "/trpc",
        req: request,
        router: flagsEvaluationRouter,
        createContext: () => ({
          evaluation: {
            credentialed: request.headers.has("authorization"),
            snapshot: read,
            evaluate: () => ({ kind: "missing" as const }),
          },
        }),
      });
    }
    if (url.pathname === `/v1/deployments/${DEPLOYMENT}/snapshot`) {
      const match = /^"(\d+)"$/u.exec(
        request.headers.get("if-none-match") ?? "",
      );
      const result = read(
        DEPLOYMENT,
        match?.[1] === undefined ? undefined : Number(match[1]),
      );
      const etag = { ETag: `"${String(state.revision)}"` };
      if (result.kind === "not-modified") {
        return new Response(null, { status: 304, headers: etag });
      }
      return Response.json(
        result.kind === "snapshot"
          ? {
              deployment: result.deployment,
              revision: result.revision,
              flags: result.flags,
            }
          : {},
        { headers: etag },
      );
    }
    return new Response("404 Not Found", { status: 404 });
  };
  vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) =>
    handle(requestOf(input, init)),
  );
  return state;
}

function environment(transport: "rest" | "trpc") {
  return {
    FEATURE_FLAGS_MODE: "flags",
    FLAGS_URL: URL_BASE,
    FLAGS_DEPLOYMENT: DEPLOYMENT,
    FLAGS_TRANSPORT: transport,
  };
}

afterEach(async () => {
  await shutdownFeatureFlags();
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe.each(["rest", "trpc"] as const)("FLAGS_TRANSPORT=%s", (transport) => {
  const snapshotPath =
    transport === "rest"
      ? `/v1/deployments/${DEPLOYMENT}/snapshot`
      : "/trpc/evaluation.snapshot";

  test("starts from the snapshot, polls conditionally, and sends no credentials", async () => {
    const flags = fakeFlags();
    await initFeatureFlags({ environment: environment(transport) });

    await expect(
      isEnabled("ai_reports_enabled", { default: false, targetingKey: "svc" }),
    ).resolves.toMatchObject({ value: true, errorCode: undefined });

    // Unchanged revision: the conditional read keeps the held snapshot.
    await expect(refreshFlagSnapshot()).resolves.toBe(true);
    // A write: the next read carries the new document.
    flags.revision = 4;
    flags.flags = [booleanFlag(false)];
    await expect(refreshFlagSnapshot()).resolves.toBe(true);
    await expect(
      isEnabled("ai_reports_enabled", { default: true, targetingKey: "svc" }),
    ).resolves.toMatchObject({ value: false, errorCode: undefined });

    expect(flags.requests.map((request) => request.url.pathname)).toEqual([
      snapshotPath,
      snapshotPath,
      snapshotPath,
    ]);
    for (const request of flags.requests) {
      expect(request.headers.get("authorization")).toBeNull();
    }
    const conditional = flags.requests.map((request) =>
      transport === "rest"
        ? request.headers.get("if-none-match")
        : JSON.parse(request.url.searchParams.get("input") ?? "null"),
    );
    expect(conditional).toEqual(
      transport === "rest"
        ? [null, '"3"', '"3"']
        : [
            { deployment: DEPLOYMENT },
            { deployment: DEPLOYMENT, knownRevision: 3 },
            { deployment: DEPLOYMENT, knownRevision: 3 },
          ],
    );
  });

  test("Flags down at start-up: no throw, PROVIDER_NOT_READY, then the 1s retry recovers", async () => {
    vi.useFakeTimers();
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const flags = fakeFlags();
    flags.online = false;
    const failures: string[] = [];

    await initFeatureFlags({
      environment: environment(transport),
      onInitializationFailure: (message) => failures.push(message),
    });

    const duringOutage = await isEnabled("ai_reports_enabled", {
      default: false,
      targetingKey: "svc",
    });
    expect(duringOutage).toMatchObject({
      value: false,
      errorCode: "PROVIDER_NOT_READY",
    });
    expect(isAbsent(duringOutage)).toBe(true);
    expect(failures).toEqual([
      expect.stringContaining("Flags snapshot transport unavailable"),
    ]);

    flags.online = true;
    await vi.advanceTimersByTimeAsync(1000);
    await expect(
      isEnabled("ai_reports_enabled", { default: false, targetingKey: "svc" }),
    ).resolves.toMatchObject({ value: true, errorCode: undefined });
    // Every attempt used the configured transport, never the other one.
    expect(
      new Set(flags.requests.map((request) => request.url.pathname)),
    ).toEqual(new Set([snapshotPath]));
  });

  test("keeps the last good snapshot when Flags goes down after start-up", async () => {
    const flags = fakeFlags();
    await initFeatureFlags({ environment: environment(transport) });
    flags.online = false;
    await expect(refreshFlagSnapshot()).resolves.toBe(false);
    await expect(
      isEnabled("ai_reports_enabled", { default: false, targetingKey: "svc" }),
    ).resolves.toMatchObject({ value: true, errorCode: undefined });
  });

  test("an unknown deployment is unavailability, not a contract break", async () => {
    fakeFlags();
    const provider = new FlagsProvider({
      url: URL_BASE,
      deployment: "scout/beta",
      pollIntervalSeconds: 0,
      transport,
    });
    await expect(provider.initialize()).rejects.toThrow(
      SnapshotUnavailableError,
    );
    await provider.onClose();
  });
});

describe("tRPC transport", () => {
  test("does not fall back to REST when the server has no /trpc", async () => {
    const requests: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation(async (input, init) => {
      const request = requestOf(input, init);
      requests.push(new URL(request.url).pathname);
      return new Response("404 Not Found", { status: 404 });
    });
    const provider = new FlagsProvider({
      url: URL_BASE,
      deployment: DEPLOYMENT,
      pollIntervalSeconds: 0,
      transport: "trpc",
    });
    await expect(provider.initialize()).rejects.toThrow(
      /flags snapshot request failed: 404/u,
    );
    expect(requests).toEqual(["/trpc/evaluation.snapshot"]);
    await provider.onClose();
  });

  test("a 200 that is not tRPC JSON is a broken contract", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response("<html>", { status: 200 }),
    );
    const provider = new FlagsProvider({
      url: URL_BASE,
      deployment: DEPLOYMENT,
      pollIntervalSeconds: 0,
      transport: "trpc",
    });
    await expect(provider.initialize()).rejects.toThrow(SyntaxError);
    await provider.onClose();
  });

  test("an unconditional not-modified reply is a broken contract", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      Response.json({
        result: { data: { kind: "not-modified", revision: 1 } },
      }),
    );
    const provider = new FlagsProvider({
      url: URL_BASE,
      deployment: DEPLOYMENT,
      pollIntervalSeconds: 0,
      transport: "trpc",
    });
    await expect(provider.initialize()).rejects.toThrow(SnapshotContractError);
    await provider.onClose();
  });

  test("honours the request timeout", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(
      async (_input, init) =>
        new Promise<Response>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new DOMException("aborted", "AbortError"));
          });
        }),
    );
    const provider = new FlagsProvider({
      url: URL_BASE,
      deployment: DEPLOYMENT,
      pollIntervalSeconds: 0,
      transport: "trpc",
      requestTimeoutMilliseconds: 20,
    });
    await expect(provider.initialize()).rejects.toThrow(
      "Flags snapshot request aborted",
    );
    await provider.onClose();
  });
});
