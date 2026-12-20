import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { createElement } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import {
  createTestQueryClient,
  withTRPCProviders,
} from "@shepherdjerred/console-client/testing";
import {
  createThemeStore,
  type ThemeEnvironment,
} from "@shepherdjerred/console-ui";
import { describe, expect, test } from "vitest";
import { createFeedsTRPCClient, TRPCProvider } from "./api.ts";
import { createFeedsRouter } from "./router.tsx";
import { categorySearch, entriesSearch } from "./search.ts";

const noop = (): void => {
  // Memory router tests do not use browser theme listeners.
};

const environment: ThemeEnvironment = {
  storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
  darkQuery: { matches: false, addEventListener: noop },
  root: { dataset: {} },
  onStorage: noop,
};

const theme = createThemeStore("feeds-router-test", environment);

function leafMatchFor(initialUrl: string) {
  const history = createMemoryHistory({ initialEntries: [initialUrl] });
  const router = createFeedsRouter(theme, history);
  const loc = router.state.location;
  return router.matchRoutes(loc.pathname, loc.search).at(-1);
}

describe("Feeds search validation", () => {
  test("entriesSearch validates ?q= and strips unknown keys", () => {
    expect(entriesSearch({ q: "sqlite fts5", junk: "ignored" })).toEqual({
      q: "sqlite fts5",
    });
    expect(entriesSearch({ q: 1234 })).toEqual({ q: "1234" });
    expect(entriesSearch({ q: ["bad"] })).toEqual({ q: undefined });
    expect(entriesSearch({})).toEqual({ q: undefined });
  });

  test("categorySearch validates ?view=unread|all and ?q=, dropping invalid values", () => {
    expect(categorySearch({ view: "all", q: "rust" })).toEqual({
      view: "all",
      q: "rust",
    });
    expect(categorySearch({ view: "invalid", q: "rust" })).toEqual({
      view: undefined,
      q: "rust",
    });
    expect(categorySearch({ view: "unread" })).toEqual({
      view: "unread",
      q: undefined,
    });
  });
});

describe("Feeds TanStack Router routes", () => {
  test("matches all console paths and preserves validated search parameters", () => {
    for (const entry of [
      { url: "/", routeId: "/", params: {}, search: { q: undefined } },
      { url: "/all?q=bun", routeId: "/all", params: {}, search: { q: "bun" } },
      {
        url: "/starred",
        routeId: "/starred",
        params: {},
        search: { q: undefined },
      },
      {
        url: "/auto-read",
        routeId: "/auto-read",
        params: {},
        search: { q: undefined },
      },
      { url: "/feeds", routeId: "/feeds", params: {}, search: {} },
      {
        url: "/category/Engineering%20%26%20Infra?view=all&q=rust",
        routeId: "/category/$category",
        params: { category: "Engineering & Infra" },
        search: { view: "all", q: "rust" },
      },
      {
        url: "/feed/42?q=release",
        routeId: "/feed/$feedId",
        params: { feedId: "42" },
        search: { q: "release" },
      },
    ]) {
      const leaf = leafMatchFor(entry.url);
      expect(leaf?.routeId, entry.url).toBe(entry.routeId);
      expect(leaf?.params, entry.url).toEqual(entry.params);
      expect(leaf?.search, entry.url).toEqual(entry.search);
    }
  });

  test("drops invalid category ?view= while keeping valid ?q=", () => {
    const leaf = leafMatchFor("/category/AI?view=bogus&q=agents");
    expect(leaf?.routeId).toBe("/category/$category");
    expect(leaf?.search).toEqual({ view: undefined, q: "agents" });
  });

  test("renders the not-found page inside the console shell for unknown and invalid URLs", async () => {
    for (const unknownUrl of [
      "/unknown",
      "/category/a/b",
      "/feed/1/extra",
      "/feed/0",
      "/feed/not-a-number",
    ]) {
      const router = createFeedsRouter(
        theme,
        createMemoryHistory({ initialEntries: [unknownUrl] }),
      );
      await router.load();
      const queryClient = createTestQueryClient();
      const wrap = withTRPCProviders({
        queryClient,
        trpcClient: createFeedsTRPCClient(),
        TRPCProvider,
      });
      const html = renderToStaticMarkup(
        wrap(createElement(RouterProvider, { router })),
      );
      expect(html, unknownUrl).toContain('class="ui-shell"');
      expect(html, unknownUrl).toContain("Page not found.");
      expect(html, unknownUrl).toContain("Return to Unread");
    }
  });
});
