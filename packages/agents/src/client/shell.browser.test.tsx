import "@shepherdjerred/console-ui/styles/index.css";

import {
  createConsoleQueryClient,
  createConsoleTRPCClient,
} from "@shepherdjerred/console-client";
import { mountRouter } from "@shepherdjerred/console-client/testing";
import {
  assertOptionAShellResponsiveAndAccessible,
  extractRequestUrl,
  setViewport,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { createMemoryHistory } from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import type { AppRouter } from "@shepherdjerred/agents/router.ts";
import { createAppRouter } from "#client/routes.tsx";
import { TRPCProvider } from "#client/trpc.ts";

Reflect.set(globalThis, "IS_REACT_ACT_ENVIRONMENT", true);

describe("Agents Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      if (extractRequestUrl(input).includes("/trpc/")) {
        return Promise.resolve(
          Response.json({
            result: {
              data: {
                items: [],
                total: 0,
                counts: { running: 0, idle: 0, offline: 0 },
              },
            },
          }),
        );
      }
      return Promise.resolve(Response.json({ results: [], consoles: {} }));
    });

    const queryClient = createConsoleQueryClient({
      queries: { retry: false, staleTime: Infinity },
    });
    const trpcClient = createConsoleTRPCClient<AppRouter>();
    const router = createAppRouter(
      createMemoryHistory({ initialEntries: ["/"] }),
    );
    const mounted = await mountRouter(router, (app) => (
      <QueryClientProvider client={queryClient}>
        <TRPCProvider queryClient={queryClient} trpcClient={trpcClient}>
          {app}
        </TRPCProvider>
      </QueryClientProvider>
    ));

    try {
      await assertOptionAShellResponsiveAndAccessible({
        paletteQuery: "Archive",
      });
    } finally {
      mounted.unmount();
      vi.restoreAllMocks();
      delete document.documentElement.dataset["theme"];
      await setViewport();
    }
  }, 20_000);
});
