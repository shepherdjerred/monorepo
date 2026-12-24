import { Hono } from "hono";
import { describe, expect, it, vi } from "vitest";

import { createLlmGatewayServerModule } from "#modules/llm/server.ts";
import { mountModules } from "#server/platform/module";

import { createReportQueue } from "./queue.ts";

const STAYS = new AbortController().signal;

function gate() {
  return Promise.withResolvers<string>();
}

describe("createReportQueue", () => {
  it("runs one report at a time, in the order asked", async () => {
    const queue = createReportQueue();
    const first = gate();
    const second = gate();
    const started: string[] = [];
    const runs = [
      queue.run(STAYS, () => {
        started.push("first");
        return first.promise;
      }),
      queue.run(STAYS, () => {
        started.push("second");
        return second.promise;
      }),
    ];
    await Promise.resolve();
    expect(started).toEqual(["first"]);
    first.resolve("a");
    await runs[0];
    await vi.waitFor(() => {
      expect(started).toEqual(["first", "second"]);
    });
    second.resolve("b");
    expect(await Promise.all(runs)).toEqual(["a", "b"]);
  });

  it("gives its place away after a failure", async () => {
    const queue = createReportQueue();
    await expect(
      queue.run(STAYS, () => Promise.reject(new Error("refused"))),
    ).rejects.toThrow("refused");
    expect(await queue.run(STAYS, () => Promise.resolve("next"))).toBe("next");
  });

  it("drops a caller that waited too long or left, without running it", async () => {
    const queue = createReportQueue(5);
    const running = gate();
    const active = queue.run(STAYS, () => running.promise);
    const work = vi.fn(() => Promise.resolve("never"));
    const leaver = new AbortController();
    const left = queue.run(leaver.signal, work);
    leaver.abort();
    expect(await left).toBeNull();
    expect(await queue.run(STAYS, work)).toBeNull();
    running.resolve("done");
    expect(await active).toBe("done");
    expect(work).not.toHaveBeenCalled();
    expect(await queue.run(STAYS, () => Promise.resolve("free"))).toBe("free");
  });
});

describe("ledger reports through Hub", () => {
  it("holds other reports, not cheap reads, until one is done or left", async () => {
    // The first report never answers; it ends only when it is cancelled.
    const forward = vi.fn((_url: URL, request: RequestInit) =>
      forward.mock.calls.length === 1
        ? new Promise<Response>((_resolve, reject) => {
            request.signal?.addEventListener("abort", () => {
              reject(new Error("cancelled"));
            });
          })
        : Promise.resolve(Response.json([])),
    );
    const app = new Hono();
    mountModules(app, [
      createLlmGatewayServerModule({
        origin: "http://gateway.test",
        token: "fixture-token",
        authorize: () => Promise.resolve(null),
        fetch: forward,
      }),
    ]);
    const browser = new AbortController();
    const left = app.request("/api/llm/sessions", { signal: browser.signal });
    await vi.waitFor(() => {
      expect(forward).toHaveBeenCalledTimes(1);
    });
    const keys = app.request("/api/llm/keys");
    const quotas = await app.request("/api/llm/quotas");
    expect(quotas.status).toBe(200);
    expect(forward.mock.calls.map(([url]) => url.pathname)).toEqual([
      "/admin/v1/sessions",
      "/admin/v1/quotas",
    ]);
    browser.abort();
    await left;
    const report = await keys;
    expect(report.status).toBe(200);
    expect(forward.mock.calls.at(-1)?.[0].pathname).toBe("/admin/v1/keys");
  });
});
