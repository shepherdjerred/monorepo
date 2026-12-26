import { afterEach, expect, it, vi } from "vitest";
import { z } from "zod/v4";
import {
  fixtureConnection,
  fixtureScan,
} from "#activities/promotion/access/browser-test-support.ts";
import { capturePublicRedditReceipt } from "./public-receipt.ts";
import { PromotionBrowser } from "#activities/promotion/browser.ts";
import { promotionTarget } from "#activities/promotion/manifest.ts";

const servers: ReturnType<typeof Bun.serve>[] = [];
afterEach(async () => {
  vi.restoreAllMocks();
  for (const server of servers.splice(0)) await server.stop(true);
});
const uuid = "00000000-0000-4000-8000-000000000000";
const receiptUrl = "https://www.reddit.com/r/mcservers/comments/abc/fixture/";
const quote = "The Storm [SMP]";
const png = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
function evaluationResult(expression: string) {
  if (expression === "location.href") return receiptUrl;
  return expression.includes("const parts=location.pathname")
    ? "2026-11-09T00:00:00Z"
    : [];
}

type ProfileState = "stopped" | "starting" | "running" | "stopping";
type FixtureProfile = { name: string; state: ProfileState };
type Fault =
  | "create"
  | "create-rejected"
  | "create-late"
  | "start"
  | "snapshot"
  | "stop"
  | "delete";

const refused = (status: number, code: string, details?: object) =>
  Response.json(
    { error: `Fixture ${code}`, code, retryable: false, details },
    { status },
  );

function harness(
  options: {
    fault?: Fault;
    cancel?: boolean;
    duplicate?: boolean;
    /** Reads during which the stopped browser still holds the profile. */
    stopLag?: number;
    /** Deletions refused because Chrome still holds the files. */
    deleteLag?: number;
    snapshotReloads?: number;
  } = {},
) {
  const controller = new AbortController();
  const persistent: FixtureProfile = {
    name: "storm-promotion-reddit",
    state: "running",
  };
  const profiles = new Map([[persistent.name, { ...persistent }]]);
  if (options.duplicate === true) {
    vi.spyOn(crypto, "randomUUID").mockReturnValue(uuid);
    const name = `storm-public-${uuid}`;
    profiles.set(name, { name, state: "running" });
  }
  const calls: { method: string; path: string }[] = [];
  let stopReads = options.stopLag ?? 0;
  let deleteRefusals = options.deleteLag ?? 0;
  let snapshotReloads = options.snapshotReloads ?? 0;

  const create = async (request: Request) => {
    const { name } = z
      .strictObject({ name: z.string(), exclusive: z.literal(true) })
      .parse(await request.json());
    if (profiles.has(name)) return refused(409, "profile_exists");
    if (options.fault === "create-rejected")
      return refused(500, "profile_create_failed", { outcome: "rejected" });
    const add = () => profiles.set(name, { name, state: "stopped" });
    if (options.fault === "create-late") {
      setTimeout(add, 300);
      return refused(500, "profile_create_failed", { outcome: "uncertain" });
    }
    add();
    return options.fault === "create"
      ? new Response("Creation response lost", { status: 503 })
      : Response.json({ name, created: true });
  };
  const read = (profile: FixtureProfile) => {
    if (profile.state === "stopping" && stopReads-- <= 0)
      profile.state = "stopped";
    return Response.json({ id: profile.name, ...profile });
  };
  const remove = (profile: FixtureProfile) => {
    if (profile.state !== "stopped")
      throw new Error("Cannot remove a running fixture profile");
    if (options.fault === "delete")
      return new Response("Delete failed", { status: 503 });
    if (deleteRefusals-- > 0) return refused(409, "profile_in_use");
    profiles.delete(profile.name);
    return Response.json({ deleted: true });
  };
  const profileRequest = async (request: Request, path: string) => {
    if (path === "/v1/profiles") return await create(request);
    const [, name = "", verb] =
      /^\/v1\/profiles\/([^/]+)(?:\/(start|stop))?$/.exec(path) ?? [];
    const profile = profiles.get(name);
    if (profile === undefined) return refused(404, "profile_not_found");
    if (verb === "start") {
      profile.state = "running";
      return options.fault === "start"
        ? new Response("Start response lost", { status: 503 })
        : Response.json({ id: "session" });
    }
    if (verb === "stop") {
      if (options.fault === "stop")
        return new Response("Stop failed", { status: 503 });
      profile.state = "stopping";
      return Response.json({ stopped: true });
    }
    return request.method === "DELETE" ? remove(profile) : read(profile);
  };
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: async (request) => {
      const path = new URL(request.url).pathname;
      calls.push({ method: request.method, path });
      if (path.startsWith("/v1/profiles"))
        return await profileRequest(request, path);
      if (path === "/v1/tabs/open") return Response.json({ id: "page" });
      if (path === "/v1/tabs/page/evaluate") {
        const { expression } = z
          .object({ expression: z.string() })
          .parse(await request.json());
        return Response.json({
          result: evaluationResult(expression),
        });
      }
      if (path === "/v1/tabs/page/snapshot") {
        if (options.cancel === true)
          controller.abort(new Error("Fixture cancellation"));
        return options.fault === "snapshot"
          ? new Response("Snapshot failed", { status: 503 })
          : snapshotReloads-- > 0
            ? refused(409, "page_changed")
            : Response.json({
                ...fixtureScan,
                nodes: [{ ref: "e1", role: "heading", name: quote }],
              });
      }
      return path === "/v1/tabs/page/screenshot"
        ? new Response(png)
        : new Response("Unexpected fixture route", { status: 500 });
    },
  });
  servers.push(server);
  const input = {
    target: promotionTarget("reddit-mcservers"),
    url: receiptUrl,
    ...fixtureConnection(server),
    signal: controller.signal,
    expectedQuote: quote,
    saveEvidence: async (bytes: Uint8Array) => {
      expect(bytes).toEqual(png);
      return "fixture.png";
    },
  };
  return { input, profiles, calls, persistent, controller };
}

const anonymousPath: unknown = expect.stringMatching(
  /^\/v1\/profiles\/storm-public-[\da-f-]{36}$/,
);

it("stops and deletes its anonymous profile after successful verification, preserving the signed-in profile", async () => {
  const test = harness({ stopLag: 2, deleteLag: 1 });
  const beforeRedditNavigation = vi.fn(() => Promise.resolve());
  const receipt = await capturePublicRedditReceipt({
    ...test.input,
    beforeRedditNavigation,
  });
  expect(beforeRedditNavigation).toHaveBeenCalledTimes(1);
  expect(receipt).toMatchObject({
    url: receiptUrl,
    screenshotKey: "fixture.png",
  });
  expect([...test.profiles.values()]).toEqual([test.persistent]);
  expect(test.calls.filter((call) => call.path.endsWith("/stop"))).toHaveLength(
    1,
  );
  // The last request confirms that the profile is gone.
  expect(test.calls.slice(-2)).toEqual([
    { method: "DELETE", path: anonymousPath },
    { method: "GET", path: anonymousPath },
  ]);
  expect(
    test.calls.some((call) => call.path.includes(test.persistent.name)),
  ).toBe(false);
});

it("reads the public page again when Reddit reloads it", async () => {
  const test = harness({ snapshotReloads: 2 });
  expect(await capturePublicRedditReceipt(test.input)).toMatchObject({
    screenshotKey: "fixture.png",
  });
  expect(
    test.calls.filter((call) => call.path.endsWith("/snapshot")),
  ).toHaveLength(3);
});

it.each(["create", "start", "snapshot"] as const)(
  "cleans up after a failed %s response, even before a tab ID is returned",
  async (fault) => {
    const test = harness({ fault });
    await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow("503");
    expect([...test.profiles.values()]).toEqual([test.persistent]);
    expect(test.calls).toContainEqual({
      method: "DELETE",
      path: anonymousPath,
    });
  },
);

it("finishes owned cleanup after task cancellation", async () => {
  const test = harness({ cancel: true });
  await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow(
    /cancellation|abort/i,
  );
  expect(test.controller.signal.aborted).toBe(true);
  expect([...test.profiles.values()]).toEqual([test.persistent]);
});

it("does not reuse or delete an existing profile if its generated name collides", async () => {
  const test = harness({ duplicate: true });
  await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow(
    "profile_exists",
  );
  expect(test.profiles.size).toBe(2);
  expect(test.calls).toEqual([{ method: "POST", path: "/v1/profiles" }]);
});

it("does not clean up when creation was definitively rejected", async () => {
  const test = harness({ fault: "create-rejected" });
  await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow(
    "profile_create_failed",
  );
  expect(test.calls).toEqual([{ method: "POST", path: "/v1/profiles" }]);
});

it("reads an uncertain creation back until a late profile is removed", async () => {
  const test = harness({ fault: "create-late" });
  await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow(
    "uncertain",
  );
  expect([...test.profiles.values()]).toEqual([test.persistent]);
  expect(test.calls.at(-1)).toEqual({ method: "GET", path: anonymousPath });
  expect(test.calls).toContainEqual({ method: "DELETE", path: anonymousPath });
});

it("rejects combining anonymous ownership with a supplied persistent profile", () => {
  const test = harness();
  expect(
    () =>
      new PromotionBrowser(test.input.target, test.input, {
        signal: test.input.signal,
        temporaryProfile: true,
        profile: test.persistent.name,
      }),
  ).toThrow("cannot reuse");
  expect(test.calls).toHaveLength(0);
});

it.each(["stop", "delete"] as const)(
  "reports failed %s cleanup without forcibly deleting active profiles",
  async (fault) => {
    const test = harness({ fault });
    await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow(
      "Anonymous browser cleanup",
    );
    expect(test.profiles.get(test.persistent.name)).toEqual(test.persistent);
    expect(test.profiles.size).toBe(2);
    if (fault === "stop")
      expect(test.calls.some((call) => call.method === "DELETE")).toBe(false);
  },
);

it("makes successful disposal idempotent without touching persistent browser lifecycle", async () => {
  const test = harness();
  const browser = new PromotionBrowser(test.input.target, test.input, {
    signal: test.input.signal,
    temporaryProfile: true,
  });
  await browser.open(receiptUrl);
  await browser.close();
  const requests = test.calls.length;
  await browser.close();
  expect(test.calls).toHaveLength(requests);
  expect([...test.profiles.values()]).toEqual([test.persistent]);
});

it("reports a failed public page before its profile closes", async () => {
  const test = harness({ fault: "snapshot" });
  await expect(capturePublicRedditReceipt(test.input)).rejects.toThrow();
  const paths = test.calls.map((call) => call.path);
  const reported = paths.indexOf("/v1/tabs/page/report");
  expect(reported).toBeGreaterThan(-1);
  expect(paths.findIndex((path) => path.endsWith("/stop"))).toBeGreaterThan(
    reported,
  );
});
