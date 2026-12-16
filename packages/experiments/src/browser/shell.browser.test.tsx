import "@shepherdjerred/console-ui/styles/index.css";

import { createTestQueryClient } from "@shepherdjerred/console-client/testing";
import {
  assertOptionAShellResponsiveAndAccessible,
  extractRequestUrl,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import { createStandaloneExperimentsRouter } from "./standalone-shell.tsx";

describe("Experiments standalone Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      if (extractRequestUrl(input).includes("/api/experiments/trpc")) {
        return Promise.resolve(
          Response.json({
            result: {
              data: {
                items: [],
                counts: {
                  draft: 0,
                  running: 0,
                  due: 0,
                  decided: 0,
                  archived: 0,
                },
              },
            },
          }),
        );
      }
      return Promise.resolve(Response.json({ results: [], consoles: {} }));
    });

    const queryClient = createTestQueryClient();
    const router = createStandaloneExperimentsRouter(
      createMemoryHistory({ initialEntries: ["/experiments"] }),
    );
    await router.load();
    const unmount = await mountBrowserNode(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        paletteQuery: "New experiment",
      });
    } finally {
      await unmount();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
