import { matchRoutes } from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { queryClient } from "#src/lib/query/query-client.ts";
import { homeLoader } from "#src/lib/routes/route-loaders.ts";
import { routes } from "#src/router.tsx";

function queriedKeys(spy: { mock: { calls: unknown[][] } }): string[] {
  return spy.mock.calls.map((call) => JSON.stringify(call[0]));
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("the home loader", () => {
  test("warms the access check, then the page once access is there", async () => {
    const query = vi
      .spyOn(queryClient, "query")
      .mockResolvedValueOnce({ state: "available", guildCount: 2 })
      .mockResolvedValueOnce(undefined);
    expect(homeLoader()).toBeNull();
    await vi.waitFor(() => {
      expect(query).toHaveBeenCalledTimes(2);
    });
    const [status, overview] = queriedKeys(query);
    expect(status).toContain("consumerPlayer");
    expect(overview).toContain("consumerHome");
  });

  test("never asks for the page of someone who has no access to it", async () => {
    const query = vi
      .spyOn(queryClient, "query")
      .mockResolvedValue({ state: "feature_disabled" });
    expect(homeLoader()).toBeNull();
    await vi.waitFor(() => {
      expect(query).toHaveBeenCalledTimes(1);
    });
    await Promise.resolve();
    expect(query).toHaveBeenCalledTimes(1);
  });

  test("a failed check is the page's to report, not the loader's", async () => {
    const query = vi
      .spyOn(queryClient, "query")
      .mockRejectedValue(new Error("unavailable"));
    expect(homeLoader()).toBeNull();
    await vi.waitFor(() => {
      expect(query).toHaveBeenCalledTimes(1);
    });
  });
});

describe("the home route", () => {
  test("is the index of the signed-in app, with its loader", () => {
    const route = matchRoutes(routes, "/")?.at(-1)?.route;
    expect(route?.index).toBe(true);
    expect(route?.loader).toBe(homeLoader);
  });
});
