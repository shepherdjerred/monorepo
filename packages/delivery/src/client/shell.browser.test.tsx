import "@shepherdjerred/console-ui/styles/index.css";

import { HeaderBar, State } from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  Outlet,
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, test, vi } from "vitest";
import type { ChangeFeed } from "#client/change-feed.ts";
import { queries } from "#client/queries.ts";
import { DeliveryShell } from "#client/shell/shell-nav.tsx";

const noop = (): void => {
  // Test feed never emits live events.
};

const staticFeed: ChangeFeed = {
  start: noop,
  getSnapshot: () => "live",
  subscribe: () => noop,
};

describe("Delivery Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(
        Response.json({
          results: [],
          consoles: {},
          hiddenConsoles: ["agents"],
        }),
      ),
    );
    const queryClient = new QueryClient({
      defaultOptions: { queries: { retry: false, staleTime: Infinity } },
    });
    queryClient.setQueryData(queries.approvals().queryKey, []);
    queryClient.setQueryData(queries.identity().queryKey, {
      id: "human:jerred",
      kind: "human",
      scopes: ["read"],
    });

    const rootRoute = createRootRoute({
      component: () => (
        <DeliveryShell feed={staticFeed}>
          <main id="main" tabIndex={-1}>
            <HeaderBar title="Delivery" />
            <Outlet />
          </main>
        </DeliveryShell>
      ),
    });
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/",
      component: () => <State kind="empty">All environments current.</State>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/"] }),
    });
    await router.load();
    const unmount = await mountBrowserNode(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        pinnedRailLabel: "Delivery",
        paletteQuery: "Deployments",
      });
      // The shell asks Hub which consoles to hide.
      await vi.waitFor(() => {
        expect(
          document.querySelector('button[aria-label="All 14 consoles"]'),
        ).not.toBeNull();
      });
    } finally {
      await unmount();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
