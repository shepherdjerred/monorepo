// @vitest-environment jsdom
import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, describe, expect, it, vi } from "vitest";

import { registry } from "./modules.ts";
import { RegistryProvider } from "./platform/registry.tsx";
import { createHubRouter } from "./router.tsx";
import { trpcClient, TRPCProvider } from "./trpc.ts";

// jsdom has no `matchMedia`; uPlot asks it for the pixel ratio when the
// route tree's chart code loads. Hoisted above the imports.
vi.hoisted(() => {
  Reflect.set(globalThis, "matchMedia", () => ({
    matches: false,
    addEventListener: () => {
      // The ratio never changes in a test.
    },
    removeEventListener: () => {
      // Nothing was added.
    },
  }));
});

/** The router after it resolved `url`: the leaf route, its params and search. */
async function resolve(url: string) {
  const router = createHubRouter(
    createMemoryHistory({ initialEntries: [url] }),
  );
  await router.load();
  const leaf = router.state.matches.at(-1);
  return {
    href: router.state.location.href,
    routeId: leaf?.routeId,
    params: leaf?.params,
    search: leaf?.search,
  };
}

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);
// jsdom has no ResizeObserver; the gallery's overflow-aware pieces ask for one.
Reflect.set(
  globalThis,
  "ResizeObserver",
  class {
    observe(): void {
      // Sizes never change in a test.
    }
    unobserve(): void {
      // Nothing observed.
    }
    disconnect(): void {
      // Nothing observed.
    }
  },
);
// The shell subscribes to live changes; nothing answers in a test.
Reflect.set(
  globalThis,
  "EventSource",
  class {
    close(): void {
      // Nothing to close.
    }
    addEventListener(): void {
      // No events arrive.
    }
  },
);

const unmounts: (() => void)[] = [];
afterEach(() => {
  for (const unmount of unmounts.splice(0)) unmount();
});

/** Hub as the browser renders it at `url`: providers, shell and page. */
async function mount(url: string) {
  const router = createHubRouter(
    createMemoryHistory({ initialEntries: [url] }),
  );
  const queryClient = createTestQueryClient();
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () => {
    await router.load();
    root.render(
      <QueryClientProvider client={queryClient}>
        <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
          <RegistryProvider registry={registry}>
            <RouterProvider router={router} />
          </RegistryProvider>
        </TRPCProvider>
      </QueryClientProvider>,
    );
  });
  unmounts.push(() => {
    act(() => {
      root.unmount();
    });
    container.remove();
  });
  return { router, container };
}

/** The page's `main`, once it has rendered (a page chunk loads lazily). */
async function mainText(container: HTMLElement): Promise<string> {
  await vi.waitFor(() => {
    expect(container.querySelector("#content main")).not.toBeNull();
  });
  return container.querySelector("#content main")?.textContent ?? "";
}

describe("Hub's route tree", () => {
  it("declares every page Hub serves, under its URL", () => {
    const router = createHubRouter(createMemoryHistory());
    expect(Object.keys(router.routesByPath).toSorted()).toEqual(
      [
        "/",
        "/overview",
        "/cluster",
        "/services",
        "/services/$id",
        "/monorepo",
        "/code-review",
        "/flow",
        "/delivery",
        "/renovate",
        "/product",
        "/ai",
        "/maintenance",
        "/review",
        "/reports",
        "/reports/runs/$id",
        "/reports/digests/$kind/$periodKey",
        "/reports/mail/$id",
        "/alerts",
        "/alerts/$id",
        "/house",
        "/history",
        "/system",
        "/the-storm",
        "/promotion",
        "/kit",
        "/kit/detail",
        "/incidents",
        "/incidents/maintenance",
        "/incidents/history",
        "/incidents/new",
        "/incidents/$ref",
        "/traces",
        "/traces/$traceId",
        "/brim",
        "/brim/usage",
        "/brim/sessions",
        "/brim/sessions/$sessionId",
        "/brim/sessions/$sessionId/requests/$captureId",
        "/brim/priorities",
        "/experiments",
        "/experiments/new",
        "/experiments/$id",
      ].toSorted(),
    );
  });

  it("points every sidebar and palette entry at a declared route", () => {
    const router = createHubRouter(createMemoryHistory());
    const paths = new Set(Object.keys(router.routesByPath));
    for (const item of registry.nav) expect(paths).toContain(item.to);
  });

  it("resolves detail pages with their path parameters", async () => {
    await expect(resolve("/services/scout-for-lol")).resolves.toMatchObject({
      routeId: "/services/$id",
      params: { id: "scout-for-lol" },
    });
    await expect(
      resolve("/reports/runs/main-vuln-scan-weekly%3Alatest"),
    ).resolves.toMatchObject({
      params: { id: "main-vuln-scan-weekly:latest" },
    });
    await expect(
      resolve("/reports/digests/daily/2026-11-21"),
    ).resolves.toMatchObject({
      params: { kind: "daily", periodKey: "2026-11-21" },
    });
    await expect(resolve("/incidents/INC-12")).resolves.toMatchObject({
      routeId: "/incidents/$ref",
      params: { ref: "INC-12" },
    });
    await expect(resolve("/incidents/new")).resolves.toMatchObject({
      routeId: "/incidents/new",
    });
    await expect(resolve("/brim/sessions/4/requests/9")).resolves.toMatchObject(
      { params: { sessionId: "4", captureId: "9" } },
    );
  });

  it("validates search parameters: an invalid value is dropped, free text stays text", async () => {
    const reports = await resolve(
      "/reports?tab=bogus&verdict=changed&hasPr=1&q=1234",
    );
    expect(reports.search).toMatchObject({
      tab: undefined,
      verdict: "changed",
      hasPr: "1",
      q: "1234",
    });
    const cluster = await resolve("/cluster?tab=storage&range=forever");
    expect(cluster.search).toMatchObject({ tab: "storage", range: undefined });
    // A malformed alert filter is kept, so the page can say it is invalid.
    const alerts = await resolve("/alerts?state=typo");
    expect(alerts.search).toMatchObject({ state: "typo" });
  });

  it("serves an unknown path, and Experiments before it is configured, as not found inside the shell", async () => {
    for (const url of ["/nope", "/experiments", "/experiments/new"]) {
      const { container } = await mount(url);
      expect(await mainText(container)).toBe("Page not found.");
      expect(
        container.querySelector('nav[aria-label="Primary navigation"]'),
      ).not.toBeNull();
    }
  });

  it("moves focus to the new page's title after a navigation, not on first load", async () => {
    const { router, container } = await mount("/kit");
    await vi.waitFor(() => {
      expect(container.querySelector("#main-heading")?.textContent).toBe(
        "Console kit",
      );
    }, 10_000);
    expect(document.activeElement).toBe(document.body);

    await act(async () => {
      await router.navigate({ href: "/kit/detail" });
    });
    await vi.waitFor(() => {
      const heading = container.querySelector("#main-heading");
      expect(heading?.textContent).toBe("KubePodCrashLooping");
      expect(document.activeElement).toBe(heading);
    }, 10_000);
  }, 30_000);

  // Last: a redirect counts as a navigation, so the router keeps waiting to
  // focus the new page's heading after this test unmounts the app.
  it("sends retired URLs on with the query string and fragment intact", async () => {
    for (const [from, to] of [
      ["/overview?show=waiting", "/?show=waiting"],
      ["/delivery?range=30d#signals-work", "/flow?range=30d#signals-work"],
      ["/services/cloudflare?range=24h", "/services/networking?range=24h"],
    ] as const) {
      const { router } = await mount(from);
      await vi.waitFor(() => {
        expect(router.state.location.href).toBe(to);
      });
      // Replaced, not pushed: Back leaves the app rather than bouncing.
      expect(router.history.length).toBe(1);
    }
  });
});
