import "@shepherdjerred/console-ui/styles/index.css";

import {
  createTestQueryClient,
  mountRouter,
} from "@shepherdjerred/console-client/testing";
import {
  assertResponsiveAndAccessible,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import { SecurityIndexPage } from "#client/surface-page.tsx";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("Security Hub module accessibility", () => {
  test("renders SecurityIndexPage with 0 axe violations and 0 overflow across themes and viewports", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ result: { data: [] } })),
    );

    const queryClient = createTestQueryClient();
    const rootRoute = createRootRoute();
    const securityRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/security",
      component: SecurityIndexPage,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([securityRoute]),
      history: createMemoryHistory({ initialEntries: ["/security"] }),
    });
    const mounted = await mountRouter(router, (app) => (
      <QueryClientProvider client={queryClient}>{app}</QueryClientProvider>
    ));

    try {
      await assertResponsiveAndAccessible();
    } finally {
      mounted.unmount();
      vi.restoreAllMocks();
      delete document.documentElement.dataset["theme"];
      await setViewport();
    }
  }, 20_000);
});
