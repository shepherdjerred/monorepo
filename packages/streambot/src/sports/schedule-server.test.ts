import { expect, it, vi } from "vitest";
import { scheduleHandler } from "./schedule-server.ts";

it("continues refreshing sports with playback unavailable", async () => {
  const token = crypto.randomUUID();
  const refreshAll = vi.fn(() => Promise.resolve({}));
  const handler = scheduleHandler(token, undefined, { refreshAll });
  const request = (path: string) =>
    new Request(`http://localhost/internal/sports/${path}`, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    });

  const refresh = await handler(request("refresh"));
  const reconcile = await handler(request("reconcile"));
  expect(refresh.status).toBe(200);
  expect(refreshAll).toHaveBeenCalledOnce();
  expect(reconcile.status).toBe(503);
  await expect(reconcile.json()).resolves.toEqual({ reconciled: false });
});

it("requires the scheduler credential and exact internal POST route", async () => {
  const reconcile = vi.fn(() => Promise.resolve());
  const refreshAll = vi.fn(() => Promise.resolve({}));
  const token = crypto.randomUUID();
  const handler = scheduleHandler(token, { reconcile }, { refreshAll });
  const url = "http://localhost/internal/sports/reconcile";
  const unauthorized = await handler(new Request(url, { method: "POST" }));
  const wrongMethod = await handler(
    new Request(url, { headers: { authorization: `Bearer ${token}` } }),
  );
  const accepted = await handler(
    new Request(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    }),
  );
  expect(unauthorized.status).toBe(401);
  expect(wrongMethod.status).toBe(404);
  expect(accepted.status).toBe(200);
  expect(reconcile).toHaveBeenCalledTimes(1);
  expect(refreshAll).not.toHaveBeenCalled();
});

it("returns 503 when reconcile ignores the deadline", async () => {
  const token = crypto.randomUUID();
  const handler = scheduleHandler(
    token,
    {
      reconcile: () =>
        new Promise<void>(() => {
          // Never settles, so the request abort must answer 503.
        }),
    },
    { refreshAll: () => Promise.resolve({}) },
  );
  const response = await handler(
    new Request("http://localhost/internal/sports/reconcile", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20),
    }),
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ reconciled: false });
});

it("refreshes every provider listing on the authenticated refresh route", async () => {
  const token = crypto.randomUUID();
  const reconcile = vi.fn(() => Promise.resolve());
  const refreshAll = vi.fn(() =>
    Promise.resolve({
      streameast: { ok: true as const, events: 12, durationMs: 840 },
      tvsportslive: { ok: false as const, durationMs: 20_000 },
    }),
  );
  const handler = scheduleHandler(token, { reconcile }, { refreshAll });
  const url = "http://localhost/internal/sports/refresh";

  const unauthorized = await handler(new Request(url, { method: "POST" }));
  const accepted = await handler(
    new Request(url, {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
    }),
  );

  expect(unauthorized.status).toBe(401);
  expect(accepted.status).toBe(200);
  expect(await accepted.json()).toEqual({
    refreshed: true,
    providers: {
      streameast: { ok: true, events: 12, durationMs: 840 },
      tvsportslive: { ok: false, durationMs: 20_000 },
    },
  });
  expect(refreshAll).toHaveBeenCalledOnce();
  expect(reconcile).not.toHaveBeenCalled();
});

it("answers 503 when a refresh outlives the request deadline", async () => {
  const token = crypto.randomUUID();
  const handler = scheduleHandler(
    token,
    { reconcile: () => Promise.resolve() },
    {
      refreshAll: () =>
        new Promise(() => {
          // A provider render that never finishes.
        }),
    },
  );
  const response = await handler(
    new Request("http://localhost/internal/sports/refresh", {
      method: "POST",
      headers: { authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(20),
    }),
  );
  expect(response.status).toBe(503);
  expect(await response.json()).toEqual({ refreshed: false });
});
