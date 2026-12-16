import {
  RouterProvider,
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { renderToString } from "react-dom/server";
import { describe, expect, test } from "vitest";
import { createHubRouter } from "#client/router.tsx";
import { NewServicePage } from "./new-service-page.tsx";

describe("NewServicePage", () => {
  test("renders the guided creator form, defaults, prerequisites, and copyable toolkit command", async () => {
    const rootRoute = createRootRoute();
    const indexRoute = createRoute({
      getParentRoute: () => rootRoute,
      path: "/services/new",
      component: NewServicePage,
    });
    const router = createRouter({
      routeTree: rootRoute.addChildren([indexRoute]),
      history: createMemoryHistory({ initialEntries: ["/services/new"] }),
    });
    await router.load();
    const html = renderToString(<RouterProvider router={router} />);
    expect(html).toContain("New service");
    expect(html).toContain(
      "toolkit service new --kind console --name fleet-notes --port 7490 --host fleet-notes",
    );
    expect(html).toContain("toolkit service activate fleet-notes");
    expect(html).toContain("Effective defaults");
    expect(html).toContain("Files to create");
    expect(html).toContain("Files to patch");
    expect(html).toContain("Pre-provision private Docker Hub repository first");
  });

  test("resolves /services/new in Hub router", async () => {
    const router = createHubRouter(
      createMemoryHistory({ initialEntries: ["/services/new"] }),
    );
    await router.load();
    expect(
      router.state.matches.some((match) => match.routeId === "/services/new"),
    ).toBe(true);
  });
});
