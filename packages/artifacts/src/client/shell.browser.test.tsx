import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/base.css";
import "#client/styles/pages.css";
import "#client/styles/shell.css";

import { createConsoleTRPCClient } from "@shepherdjerred/console-client";
import {
  createTestQueryClient,
  withTRPCProviders,
} from "@shepherdjerred/console-client/testing";
import {
  assertOptionAShellResponsiveAndAccessible,
  extractRequestUrl,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import type { AppRouter } from "@shepherdjerred/artifacts/contract";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import { createAppRouter } from "#client/app.tsx";
import { TRPCProvider } from "#client/data/api.ts";

describe("Artifacts Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      if (extractRequestUrl(input).includes("/trpc/")) {
        return Promise.resolve(
          Response.json([{ result: { data: { boards: [] } } }]),
        );
      }
      return Promise.resolve(Response.json({ results: [], consoles: {} }));
    });

    const queryClient = createTestQueryClient();
    const wrap = withTRPCProviders({
      queryClient,
      trpcClient: createConsoleTRPCClient<AppRouter>(),
      TRPCProvider,
    });
    const router = createAppRouter(
      createMemoryHistory({ initialEntries: ["/"] }),
    );
    await router.load();
    const unmount = await mountBrowserNode(
      wrap(<RouterProvider router={router} />),
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        paletteQuery: "Inbox",
      });
    } finally {
      await unmount();
      queryClient.clear();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
