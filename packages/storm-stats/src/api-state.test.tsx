import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test, vi } from "vitest";
import { z } from "zod";
import { QueryClient, QueryObserver } from "@tanstack/react-query";
import { ApiError, projectApiQuery, apiQueryOptions } from "./web/api.ts";
import { renderQueryGate } from "@shepherdjerred/storm-stats/client/components/brand.tsx";

describe("API render and authorization state", () => {
  test("shows retained public data and refresh error, then clears the notice after recovery", () => {
    const failed = projectApiQuery(
      {
        data: { kind: "data", value: { count: 4 } },
        error: new Error("Connection lost"),
        isFetching: false,
      },
      "public",
    );
    expect(failed.status).toBe("degraded");
    const html = renderToStaticMarkup(
      renderQueryGate(
        { state: failed, refetch: vi.fn() },
        "Loading",
        (data) => <p>Count: {data.count}</p>,
      ),
    );
    expect(html).toContain("Count: 4");
    expect(html).toContain("Connection lost");
    const recovered = projectApiQuery(
      {
        data: { kind: "data", value: { count: 5 } },
        error: null,
        isFetching: false,
      },
      "public",
    );
    const recoveredHtml = renderToStaticMarkup(
      renderQueryGate(
        { state: recovered, refetch: vi.fn() },
        "Loading",
        (data) => <p>Count: {data.count}</p>,
      ),
    );
    expect(recoveredHtml).toContain("Count: 5");
    expect(recoveredHtml).not.toContain("Refresh failed");
  });

  test("withholds cached viewer and staff data after errors and public data on access denial", () => {
    for (const access of ["viewer", "staff"] as const) {
      const result = projectApiQuery(
        {
          data: { kind: "data", value: "sensitive" },
          error: new Error("offline"),
          isFetching: false,
        },
        access,
      );
      expect(result.status).toBe("error");
      expect(
        renderToStaticMarkup(
          renderQueryGate(
            { state: result, refetch: vi.fn() },
            "Loading",
            (data) => <p>{data}</p>,
          ),
        ),
      ).not.toContain("sensitive");
    }
    for (const status of [401, 403, 503]) {
      const result = projectApiQuery(
        {
          data: {
            kind: "unavailable",
            error: new ApiError("Access unavailable", status),
          },
          error: null,
          isFetching: false,
        },
        "public",
      );
      expect(result.status).toBe("error");
    }
  });

  test.each([
    { status: 401, message: "Sign in required", url: "/api/v1/players" },
    { status: 403, message: "Access denied", url: "/api/v1/players" },
    {
      status: 503,
      message: "Public stats temporarily unavailable",
      url: "/api/v1/players",
    },
    { status: 404, message: "Player not found", url: "/api/v1/players/ada" },
  ])(
    "keeps a definitive $status response through a later server failure",
    async ({ status, message, url }) => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ count: 1 }))
        .mockResolvedValueOnce(Response.json({ error: message }, { status }))
        .mockResolvedValueOnce(
          Response.json({ error: "Server error" }, { status: 500 }),
        )
        .mockResolvedValueOnce(Response.json({ count: 2 }));
      const client = new QueryClient();
      const observer = new QueryObserver(
        client,
        apiQueryOptions(client, url, z.object({ count: z.number() }), "public"),
      );
      try {
        let result = await observer.refetch();
        expect(projectApiQuery(result, "public")).toMatchObject({
          status: "done",
          data: { count: 1 },
        });
        result = await observer.refetch();
        expect(projectApiQuery(result, "public").status).toBe("error");
        result = await observer.refetch();
        expect(projectApiQuery(result, "public").status).toBe("error");
        result = await observer.refetch();
        expect(projectApiQuery(result, "public")).toMatchObject({
          status: "done",
          data: { count: 2 },
        });
      } finally {
        client.clear();
        fetchSpy.mockRestore();
      }
    },
  );

  test.each([404, 503])(
    "retains public data on an unrecognized HTTP %i error",
    async (status) => {
      const fetchSpy = vi
        .spyOn(globalThis, "fetch")
        .mockResolvedValueOnce(Response.json({ count: 1 }))
        .mockResolvedValueOnce(new Response("Proxy error", { status }));
      const client = new QueryClient();
      const observer = new QueryObserver(
        client,
        apiQueryOptions(
          client,
          "/api/v1/players/ada",
          z.object({ count: z.number() }),
          "public",
        ),
      );
      try {
        await observer.refetch();
        expect(
          projectApiQuery(await observer.refetch(), "public"),
        ).toMatchObject({
          status: "degraded",
          data: { count: 1 },
        });
      } finally {
        client.clear();
        fetchSpy.mockRestore();
      }
    },
  );

  test("separates public and staff query caches", () => {
    const client = new QueryClient();
    const schema = z.object({ count: z.number() });
    const staffKey = apiQueryOptions(
      client,
      "/api/v1/players",
      schema,
      "staff",
    ).queryKey;
    const publicKey = apiQueryOptions(
      client,
      "/api/v1/players",
      schema,
      "public",
    ).queryKey;
    client.setQueryData(staffKey, { count: 3 });
    expect(client.getQueryData(publicKey)).toBeUndefined();
    client.clear();
  });
});
