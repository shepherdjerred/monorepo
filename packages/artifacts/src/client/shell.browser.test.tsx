import "@shepherdjerred/console-ui/styles/index.css";
import "#client/styles/base.css";
import "#client/styles/pages.css";
import "#client/styles/shell.css";

import {
  assertOptionAShellResponsiveAndAccessible,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { QueryClientProvider } from "@tanstack/react-query";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { describe, test, vi } from "vitest";
import { createAppRouter } from "#client/app.tsx";
import { keys, queryClient } from "#client/data/api.ts";

describe("Artifacts Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ results: [], consoles: {} })),
    );
    queryClient.setQueryData(keys.inbox, { boards: [] });

    const router = createAppRouter(
      createMemoryHistory({ initialEntries: ["/"] }),
    );
    await router.load();
    const unmount = await mountBrowserNode(
      <QueryClientProvider client={queryClient}>
        <RouterProvider router={router} />
      </QueryClientProvider>,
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
