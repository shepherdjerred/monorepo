import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";
// A router without a document runs in server mode, which skips route loading.
import { renderToStaticMarkup } from "react-dom/server";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import {
  createTestQueryClient,
  mountRouter,
} from "@shepherdjerred/console-client/testing";
import { createThemeStore } from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { afterEach, describe, expect, test, vi } from "vitest";
import { DEMO_CATALOG_SUMMARY } from "./fixtures.ts";
import { catalogSearchFor, validateCatalogSearch } from "./model.ts";
import { createChartsRouter } from "./router.tsx";

const noop = (): void => undefined;
const theme = createThemeStore("charts-theme", {
  storage: () => ({ getItem: () => null, setItem: noop, removeItem: noop }),
  darkQuery: { matches: false, addEventListener: noop },
  root: { dataset: {} },
  onStorage: noop,
});

async function loadAt(url: string) {
  const router = createChartsRouter(
    theme,
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  const queryClient = createTestQueryClient();
  queryClient.setQueryData(["chart-catalog", "demo"], DEMO_CATALOG_SUMMARY);
  const html = renderToStaticMarkup(
    <QueryClientProvider client={queryClient}>
      <RouterProvider router={router} />
    </QueryClientProvider>,
  );
  return { router, html };
}

/** The label of the sidebar filter marked current. */
function currentFilter(html: string): string | undefined {
  return /aria-current="page">(?:(?!<\/button>).)*?ui-nav-text">([^<]+)</u.exec(
    html,
  )?.[1];
}

const DELIVERY_ARCHIVE = 'href="/charts/delivery-2.0.0-101844.tgz"';
const unmounts: (() => void)[] = [];

afterEach(async () => {
  for (const unmount of unmounts.splice(0)) unmount();
  vi.restoreAllMocks();
  delete document.documentElement.dataset["theme"];
  await setViewport();
});

describe("createChartsRouter", () => {
  test("validates every catalog search parameter", () => {
    expect(
      validateCatalogSearch({
        fixture: "demo",
        kind: "bogus",
        q: 1234,
        expand: "delivery, ,golink",
        unknown: "x",
      }),
    ).toEqual({ fixture: "demo", q: "1234", expand: "delivery, ,golink" });
    expect(
      validateCatalogSearch({ fixture: "live", kind: "upstream", q: ["a"] }),
    ).toEqual({ kind: "upstream" });
  });

  test("shows the page the URL's search describes", async () => {
    const { html } = await loadAt("/?fixture=demo&kind=upstream&q=cert");
    expect(currentFilter(html)).toBe("Upstream mirrors");
    expect(html).toContain('value="cert"');
    expect(html).toContain("cert-manager");
    expect(html).not.toContain(DELIVERY_ARCHIVE);
    const expanded = await loadAt("/?fixture=demo&expand=delivery");
    expect(expanded.html).toContain("ui-table-child");
  });

  test("falls back to the whole catalog for an invalid kind", async () => {
    const { html } = await loadAt("/?fixture=demo&kind=bogus&q=1234");
    expect(currentFilter(html)).toBe("All");
    // A numeric query is still text in the field.
    expect(html).toContain('value="1234"');
    const all = await loadAt("/?fixture=demo&kind=bogus");
    expect(all.html).toContain(DELIVERY_ARCHIVE);
    expect(all.html).toContain("cert-manager");
  });

  test("shows the catalog at any other path the server answers", async () => {
    const { router, html } = await loadAt("/elsewhere?fixture=demo");
    expect(router.state.location.pathname).toBe("/elsewhere");
    expect(html).toContain(DELIVERY_ARCHIVE);
  });

  test("writes the filter and query back as plain search text", async () => {
    const { router } = await loadAt("/?fixture=demo");
    const next = router.buildLocation({
      to: ".",
      search: catalogSearchFor({
        query: " 1234 ",
        filter: "first-party",
        fixture: "demo",
      }),
    });
    expect(next.href).toBe("/?fixture=demo&kind=first-party&q=1234");
  });

  test("renders Option A shell and ⌘K palette with 0 axe violations across themes and viewports", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ results: [], consoles: {} })),
    );
    const queryClient = createTestQueryClient();
    queryClient.setQueryData(["chart-catalog", "demo"], DEMO_CATALOG_SUMMARY);
    const router = createChartsRouter(
      theme,
      createMemoryHistory({ initialEntries: ["/?fixture=demo"] }),
    );
    const mounted = await mountRouter(router, (app) => (
      <QueryClientProvider client={queryClient}>{app}</QueryClientProvider>
    ));
    unmounts.push(mounted.unmount);

    await assertOptionAShellResponsiveAndAccessible({
      paletteQuery: "First-party",
    });
  }, 20_000);
});
