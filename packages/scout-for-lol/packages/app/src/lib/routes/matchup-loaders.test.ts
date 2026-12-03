import {
  matchRoutes,
  RouterContextProvider,
  type LoaderFunctionArgs,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { queryClient } from "#src/lib/query/query-client.ts";
import { consumerMatchupLoader } from "#src/lib/routes/route-loaders.ts";
import { routes } from "#src/router.tsx";

function loaderArgs(params: Record<string, string>): LoaderFunctionArgs {
  const url = "http://localhost/app/champions/103/middle/vs/134";
  return {
    request: new Request(url),
    url: new URL(url),
    pattern: "/champions/:championId/:lane/vs/:opponentChampionId",
    params,
    context: new RouterContextProvider(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("matchup loader", () => {
  test("warms the one matchup the URL names, and never blocks", () => {
    const query = vi.spyOn(queryClient, "query").mockResolvedValue(undefined);
    const result = consumerMatchupLoader(
      loaderArgs({
        championId: "103",
        lane: "middle",
        opponentChampionId: "134",
      }),
    );
    expect(result).toBeNull();
    const keys = query.mock.calls.map((call) => JSON.stringify(call[0]));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain("consumerChampion");
    expect(keys[0]).toContain("matchup");
    expect(keys[0]).toContain('"championId":103');
    expect(keys[0]).toContain('"opponentChampionId":134');
    expect(keys[0]).toContain('"lane":"middle"');
  });

  test.each([
    { championId: "x", lane: "middle", opponentChampionId: "134" },
    { championId: "103", lane: "mid", opponentChampionId: "134" },
    { championId: "103", lane: "middle", opponentChampionId: "-1" },
  ])("a URL that is not a matchup warms nothing", (params) => {
    const query = vi.spyOn(queryClient, "query").mockResolvedValue(undefined);
    expect(consumerMatchupLoader(loaderArgs(params))).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("matchup route", () => {
  test("is registered under the champion with its loader", () => {
    const route = matchRoutes(routes, "/champions/103/middle/vs/134")?.at(
      -1,
    )?.route;
    expect(route?.path).toBe(
      "champions/:championId/:lane/vs/:opponentChampionId",
    );
    expect(route?.loader).toBe(consumerMatchupLoader);
  });

  test("the champion page keeps its own route", () => {
    const route = matchRoutes(routes, "/champions/103")?.at(-1)?.route;
    expect(route?.path).toBe("champions/:championId");
  });
});
