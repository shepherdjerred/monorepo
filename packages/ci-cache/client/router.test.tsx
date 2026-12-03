// @vitest-environment jsdom
// A router without a document runs in server mode, which skips route loading.
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import { createThemeStore } from "@shepherdjerred/console-ui";
import { describe, expect, test } from "vitest";
import { createCacheRouter } from "./router.tsx";
import { cacheSearchFor, validateCacheSearch } from "./search.ts";

const noop = (): void => undefined;

/** The router at `url`, loaded, and the page it renders (`?fixture=demo` data). */
async function open(url: string) {
  const router = createCacheRouter(
    createThemeStore("ci-cache-theme", {
      storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
      darkQuery: { matches: false, addEventListener: noop },
      root: { dataset: {} },
      onStorage: noop,
    }),
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  const page = renderToStaticMarkup(
    <QueryClientProvider client={createTestQueryClient()}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  const scope =
    /aria-current="page">(?:(?!<\/button>).)*?ui-nav-text">([^<]+)</u.exec(
      page,
    )?.[1];
  return { router, page, scope };
}

describe("createCacheRouter", () => {
  test("validates every cache search parameter", () => {
    expect(
      validateCacheSearch({ ns: "bogus", q: 42, fixture: "live", extra: 1 }),
    ).toEqual({ q: "42" });
    expect(
      validateCacheSearch({ ns: "gradle", q: "a4/9c", fixture: "demo" }),
    ).toEqual({ ns: "gradle", q: "a4/9c", fixture: "demo" });
  });

  test("shows the scope and filter the URL's search describes", async () => {
    const { page, scope } = await open("/?fixture=demo&ns=gradle&q=1234");
    expect(scope).toBe("Gradle");
    expect(page).toContain('value="1234"');
  });

  test("falls back to the overview for an unknown namespace", async () => {
    const { page, scope } = await open("/?fixture=demo&ns=bogus");
    expect(scope).toBe("Overview");
    expect(page).toContain("turbo:monorepo");
    expect(page).toContain("sccache:trusted");
  });

  test("shows the page at any other path the server answers", async () => {
    const { router, scope } = await open("/elsewhere?fixture=demo&ns=gradle");
    expect(router.state.location.pathname).toBe("/elsewhere");
    expect(scope).toBe("Gradle");
  });

  test("writes the scope and query back as plain search text", async () => {
    const { router } = await open("/elsewhere?fixture=demo");
    const next = router.buildLocation({
      to: ".",
      search: cacheSearchFor({
        selected: "sccache-pr",
        query: "1234",
        fixture: "demo",
      }),
    });
    expect(next.href).toBe("/elsewhere?fixture=demo&ns=sccache-pr&q=1234");
    expect(
      cacheSearchFor({ selected: "overview", query: "  ", fixture: undefined }),
    ).toEqual({});
  });
});
