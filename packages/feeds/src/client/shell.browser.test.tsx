import "@shepherdjerred/console-ui/styles/index.css";

import { State, createThemeStore } from "@shepherdjerred/console-ui";
import {
  assertOptionAShellResponsiveAndAccessible,
  mountBrowserNode,
} from "@shepherdjerred/console-ui/testing/browser.ts";
import { describe, test, vi } from "vitest";
import { FeedsHeader, FeedsShell } from "./sidebar.tsx";

const noop = (): void => {
  // Static shell audit does not invoke action callbacks.
};

describe("Feeds Option A shell and accessibility", () => {
  test("renders Option A rail, sidebar, and ⌘K palette with 0 axe violations and 0 overflow", async () => {
    vi.spyOn(globalThis, "fetch").mockImplementation(() =>
      Promise.resolve(Response.json({ results: [], consoles: {} })),
    );
    const theme = createThemeStore();
    const summary = {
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

    const unmount = await mountBrowserNode(
      <FeedsShell
        summary={summary}
        route={{ kind: "entries", view: "unread" }}
        theme={theme}
        onNavigate={noop}
      >
        <main id="main" tabIndex={-1}>
          <FeedsHeader
            title="Unread"
            route={{ kind: "entries", view: "unread" }}
            summary={summary}
            query=""
            hasEntries={false}
            isRefreshing={false}
            isMarkingRead={false}
            onNavigate={noop}
            onRefresh={noop}
            onMarkViewRead={noop}
            onAddFeed={noop}
          />
          <State kind="empty">No unread entries.</State>
        </main>
      </FeedsShell>,
    );

    try {
      await assertOptionAShellResponsiveAndAccessible({
        paletteQuery: "Starred",
      });
    } finally {
      await unmount();
      vi.restoreAllMocks();
    }
  }, 20_000);
});
