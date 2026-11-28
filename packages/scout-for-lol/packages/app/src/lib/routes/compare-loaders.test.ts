import {
  matchRoutes,
  RouterContextProvider,
  type LoaderFunctionArgs,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { queryClient } from "#src/lib/query/query-client.ts";
import { consumerCompareLoader } from "#src/lib/routes/route-loaders.ts";
import { routes } from "#src/router.tsx";

function loaderArgs(
  url: string,
  params: Record<string, string>,
): LoaderFunctionArgs {
  return {
    request: new Request(url),
    url: new URL(url),
    pattern: "/compare/:leftPlayerId/:rightPlayerId",
    params,
    context: new RouterContextProvider(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("compare loader", () => {
  test("warms the one pair the URL names, and never blocks", () => {
    const query = vi.spyOn(queryClient, "query").mockResolvedValue(undefined);
    const result = consumerCompareLoader(
      loaderArgs("http://localhost/app/compare/3/7", {
        leftPlayerId: "3",
        rightPlayerId: "7",
      }),
    );
    expect(result).toBeNull();
    const keys = query.mock.calls.map((call) => JSON.stringify(call[0]));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain("compare");
    expect(keys[0]).toContain('"leftPlayerId":3');
    expect(keys[0]).toContain('"rightPlayerId":7');
  });

  test("ids that are not players warm nothing", () => {
    const query = vi.spyOn(queryClient, "query").mockResolvedValue(undefined);
    expect(
      consumerCompareLoader(
        loaderArgs("http://localhost/app/compare/x/7", {
          leftPlayerId: "x",
          rightPlayerId: "7",
        }),
      ),
    ).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("compare route", () => {
  test("is registered with its loader", () => {
    const route = matchRoutes(routes, "/compare/3/7")?.at(-1)?.route;
    expect(route?.loader).toBe(consumerCompareLoader);
  });
});
