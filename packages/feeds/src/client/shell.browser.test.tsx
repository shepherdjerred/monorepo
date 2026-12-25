import "@shepherdjerred/console-ui/styles/index.css";
import "./styles.css";

import { createMemoryHistory, RouterProvider } from "@tanstack/react-router";
import { act } from "react";
import {
  createTestQueryClient,
  withTRPCProviders,
} from "@shepherdjerred/console-client/testing";
import { createThemeStore } from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  extractRequestUrl,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { describe, expect, test, vi } from "vitest";
import { createFeedsTRPCClient, TRPCProvider } from "./api.ts";
import { createFeedsRouter } from "./router.tsx";

const MOCK_SUMMARY = {
  views: { unread: 4, all: 12, starred: 1, autoRead: 0 },
  stats: {
    totalFeeds: 2,
    codeFeeds: 1,
    userFeeds: 1,
    failingFeeds: 0,
    lastPolledAt: null,
  },
  categories: [
    {
      id: 1,
      label: "Engineering",
      managed: false,
      unreadCount: 4,
      feedCount: 2,
    },
  ],
};

const MOCK_ENTRIES = {
  items: [],
  totalMatching: 0,
  nextCursor: null,
};

function respondToTrpcBatch(url: string): Response {
  const pathname = new URL(url, "http://feeds.invalid").pathname;
  const procedures = pathname.replace(/^\/trpc\//u, "").split(",");
  const payload = procedures.map((proc) => {
    if (proc === "summary.get") return { result: { data: MOCK_SUMMARY } };
    if (proc === "entries.list") return { result: { data: MOCK_ENTRIES } };
    if (proc === "feeds.list") {
      return {
        result: { data: { feeds: [], categories: MOCK_SUMMARY.categories } },
      };
    }
    return { result: { data: null } };
  });
  return Response.json(payload);
}

describe("Feeds Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette over TanStack Router and tRPC with 0 axe violations and 0 overflow", async () => {
    const trpcUrls: string[] = [];
    vi.spyOn(globalThis, "fetch").mockImplementation((input) => {
      const url = extractRequestUrl(input);
      if (url.includes("/trpc/")) {
        trpcUrls.push(url);
        return Promise.resolve(respondToTrpcBatch(url));
      }
      return Promise.resolve(
        Response.json({
          results: [],
          consoles: {},
          hiddenConsoles: ["agents"],
        }),
      );
    });

    const theme = createThemeStore();
    const queryClient = createTestQueryClient();
    const wrap = withTRPCProviders({
      queryClient,
      trpcClient: createFeedsTRPCClient(),
      TRPCProvider,
    });
    const router = createFeedsRouter(
      theme,
      createMemoryHistory({ initialEntries: ["/"] }),
    );
    await router.load();
    const unmount = await mountBrowserNode(
      wrap(<RouterProvider router={router} />),
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        paletteQuery: "Starred",
      });
      // The layout asks Hub which consoles to hide.
      await vi.waitFor(() => {
        expect(
          document.querySelector('button[aria-label="All 14 consoles"]'),
        ).not.toBeNull();
      });
      expect(trpcUrls.some((url) => url.includes("summary.get"))).toBe(true);
      expect(trpcUrls.some((url) => url.includes("entries.list"))).toBe(true);

      // Navigate across routes and verify focusOnNavigate moves focus to #main-heading.
      await act(async () => {
        await router.navigate({ to: "/feeds" });
      });
      const heading = document.querySelector("#main-heading");
      expect(heading?.textContent).toBe("Feeds & Health");
      expect(document.activeElement).toBe(heading);
    } finally {
      await unmount();
      queryClient.clear();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
