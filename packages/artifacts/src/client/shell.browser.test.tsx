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
import { hiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import type { AppRouter } from "@shepherdjerred/artifacts/trpc-contract";
import { RouterProvider, createMemoryHistory } from "@tanstack/react-router";
import { describe, expect, test, vi } from "vitest";
import { createAppRouter } from "#client/app.tsx";
import { TRPCProvider } from "#client/data/api.ts";
import { SWITCHER_APPS, useSwitcherApps } from "#client/shell/app-nav.ts";

function SwitcherLabels(): React.JSX.Element {
  return (
    <p id="switcher-labels">
      {useSwitcherApps()
        .map(({ label }) => label)
        .join("|")}
    </p>
  );
}

function switcherLabels(): string[] {
  return (
    document.querySelector("#switcher-labels")?.textContent.split("|") ?? []
  );
}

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

  test("the floating nav's switcher leaves out the consoles Hub hides", async () => {
    const all = SWITCHER_APPS.map(({ label }) => label);
    hiddenConsoles.set([]);
    const unmount = await mountBrowserNode(<SwitcherLabels />);
    try {
      expect(switcherLabels()).toEqual(all);
      hiddenConsoles.set(["agents"]);
      await vi.waitFor(() => {
        expect(switcherLabels()).toEqual(
          all.filter((label) => label !== "Agents"),
        );
      });
    } finally {
      hiddenConsoles.set([]);
      await unmount();
    }
  });
});
