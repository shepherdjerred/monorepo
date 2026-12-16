import "@shepherdjerred/console-ui/styles/index.css";

import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import {
  assertResponsiveAndAccessible,
  extractRequestUrl,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import { OpenIncidentsPage } from "#client/list-page.tsx";

describe("Incidents Hub module accessibility", () => {
  test("renders OpenIncidentsPage with 0 axe violations and 0 overflow across themes and viewports", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      if (extractRequestUrl(input).includes("viewer")) {
        return Promise.resolve(
          Response.json({
            result: {
              data: {
                login: "jerred",
                displayName: "Jerred",
                isOperator: true,
              },
            },
          }),
        );
      }
      return Promise.resolve(Response.json({ result: { data: [] } }));
    });

    const queryClient = createTestQueryClient();
    const rootRoute = createRootRoute();
    const incidentsRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/incidents",
      component: OpenIncidentsPage,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([incidentsRoute]),
      history: createMemoryHistory({ initialEntries: ["/incidents"] }),
    });
    await router.load();
    const unmount = await mountBrowserNode(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    try {
      await assertResponsiveAndAccessible();
    } finally {
      await unmount();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
