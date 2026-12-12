import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { expect, test, vi } from "vitest";
import { moderationQueryOptions } from "./moderation-view.tsx";

test("moderation data survives transient errors but a denial retires it", async () => {
  const response = {
    player: null,
    brands: [],
    lifetimeMining: null,
    mining: null,
    standing: null,
    records: [],
  };
  const fetchSpy = vi
    .spyOn(globalThis, "fetch")
    .mockResolvedValueOnce(Response.json(response))
    .mockResolvedValueOnce(new Response("offline", { status: 503 }))
    .mockResolvedValueOnce(new Response("forbidden", { status: 403 }))
    .mockResolvedValueOnce(new Response("offline", { status: 503 }));
  const client = new QueryClient();
  const observer = new QueryObserver(client, moderationQueryOptions(42, ""));
  try {
    expect(Loaded.fromQueryOutcome(await observer.refetch()).status).toBe(
      "done",
    );
    expect(Loaded.fromQueryOutcome(await observer.refetch()).status).toBe(
      "degraded",
    );
    expect(Loaded.fromQueryOutcome(await observer.refetch()).status).toBe(
      "error",
    );
    expect(Loaded.fromQueryOutcome(await observer.refetch()).status).toBe(
      "error",
    );
    expect(moderationQueryOptions(42, "").queryKey).not.toEqual(
      moderationQueryOptions(43, "").queryKey,
    );
  } finally {
    observer.destroy();
    client.clear();
    fetchSpy.mockRestore();
  }
});
