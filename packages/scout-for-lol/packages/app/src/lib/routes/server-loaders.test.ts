import {
  matchRoutes,
  RouterContextProvider,
  type LoaderFunctionArgs,
} from "react-router";
import { afterEach, describe, expect, test, vi } from "vitest";
import { queryClient } from "#src/lib/query/query-client.ts";
import { consumerServerLoader } from "#src/lib/routes/route-loaders.ts";
import { routes } from "#src/router.tsx";

function loaderArgs(params: Record<string, string>): LoaderFunctionArgs {
  const url = "http://localhost/app/servers/1337623164146155593";
  return {
    request: new Request(url),
    url: new URL(url),
    pattern: "/servers/:guildId",
    params,
    context: new RouterContextProvider(),
  };
}

afterEach(() => {
  vi.restoreAllMocks();
});

describe("server loader", () => {
  test("warms the one server the URL names, and never blocks", () => {
    const query = vi.spyOn(queryClient, "query").mockResolvedValue(undefined);
    const result = consumerServerLoader(
      loaderArgs({ guildId: "1337623164146155593" }),
    );
    expect(result).toBeNull();
    const keys = query.mock.calls.map((call) => JSON.stringify(call[0]));
    expect(keys).toHaveLength(1);
    expect(keys[0]).toContain("consumerGuild");
    expect(keys[0]).toContain("server");
    expect(keys[0]).toContain('"guildId":"1337623164146155593"');
  });

  test("an id that is not a server warms nothing", () => {
    const query = vi.spyOn(queryClient, "query").mockResolvedValue(undefined);
    expect(consumerServerLoader(loaderArgs({ guildId: "nope" }))).toBeNull();
    expect(query).not.toHaveBeenCalled();
  });
});

describe("server route", () => {
  test("is registered under /servers/:guildId with its loader", () => {
    const route = matchRoutes(routes, "/servers/1337623164146155593")?.at(
      -1,
    )?.route;
    expect(route?.path).toBe("servers/:guildId");
    expect(route?.loader).toBe(consumerServerLoader);
  });
});
