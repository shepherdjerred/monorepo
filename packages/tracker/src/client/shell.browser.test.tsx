import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/tokens.css";
import "#client/styles/base.css";
import "#client/styles/layout.css";
import "#client/styles/controls.css";

import {
  assertOptionAShellResponsiveAndAccessible,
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
import { api, queryClient, TRPCProvider } from "#client/data/api.ts";
import { bootstrapKey } from "#client/data/cache.ts";
import { Shell } from "#client/shell/app.tsx";

describe("Tracker Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ results: [], consoles: {}, items: [] })),
    );
    queryClient.setQueryData(bootstrapKey, {
      teams: [
        { id: "t1", key: "AI", name: "Agent Improvement", issueCounter: 0 },
      ],
      projects: [],
      states: [
        {
          id: "s1",
          teamId: "t1",
          name: "Backlog",
          type: "backlog",
          color: "#6b7280",
          position: 0,
        },
      ],
      labels: [],
      actors: [],
      views: [],
      forumEnabled: true,
      liveUpdatesEnabled: false,
    });

    const rootRoute = createRootRoute({ component: Shell });
    const issuesRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/issues",
      staticData: { view: "issues" },
      component: () => <p>Issues workspace</p>,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([issuesRoute]),
      history: createMemoryHistory({ initialEntries: ["/issues"] }),
    });
    await router.load();
    const unmount = await mountBrowserNode(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider trpcClient={api} queryClient={queryClient}>
          <RouterProvider router={router} />
        </TRPCProvider>
      </QueryClientProvider>,
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        pinnedRailLabel: "Tracker",
        paletteQuery: "Hub",
      });
    } finally {
      await unmount();
      queryClient.clear();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
