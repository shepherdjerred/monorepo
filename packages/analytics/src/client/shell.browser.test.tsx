import "@shepherdjerred/console-ui/styles/index.css";

import { HeaderBar, State, createThemeStore } from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import { AnalyticsShell } from "#client/shell.tsx";
import { AnalyticsThemeProvider } from "#client/theme-context.tsx";

describe("Analytics Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ results: [], consoles: {} })),
    );
    const theme = createThemeStore();
    const rootRoute = createRootRoute({
      component: () => (
        <AnalyticsShell>
          <main id="main" tabIndex={-1}>
            <HeaderBar title="Analytics" />
            <Outlet />
          </main>
        </AnalyticsShell>
      ),
    });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <State kind="empty">No events in window.</State>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();
    const unmount = await mountBrowserNode(
      <AnalyticsThemeProvider store={theme}>
        <RouterProvider router={router} />
      </AnalyticsThemeProvider>,
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        pinnedRailLabel: "Analytics",
        paletteQuery: "SQL",
      });
    } finally {
      await unmount();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
