import { useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { queryComponent } from "@shepherdjerred/loaded/query-component.tsx";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import type { ViewerState } from "@shepherdjerred/orange/shared/types.ts";
import { Header } from "./components/header.tsx";
import { trackOrangeEvent } from "./lib/analytics.ts";
import { useKeyboardShortcuts } from "./lib/keyboard.ts";
import { DEFAULT_SEARCH_ROUTE } from "./lib/search-params.ts";
import { useTRPC } from "./lib/trpc.ts";
import { useFilters } from "./lib/use-filters.ts";

const KeyboardHelpDialog = queryComponent(
  "keyboard-help",
  () => import("./components/keyboard-help-dialog.tsx"),
  () => null,
);

export function useViewerState(): ViewerState | undefined {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.auth.me.queryOptions(undefined, { staleTime: 30_000 }),
  );
  return query.data;
}

export function RootShell() {
  const viewer = useViewerState();
  const { folders } = useFilters(viewer);
  const navigate = useNavigate();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);

  const globalShortcuts = useMemo(
    () => ({
      "?": () => {
        trackOrangeEvent("orange:keyboard_shortcut", { key: "?" });
        setShortcutsOpen((prev) => !prev);
      },
      "/": () => {
        trackOrangeEvent("orange:keyboard_shortcut", { key: "/" });
        void navigate({
          to: "/search",
          search: DEFAULT_SEARCH_ROUTE,
        });
      },
    }),
    [navigate],
  );
  useKeyboardShortcuts(globalShortcuts);

  return (
    <LoadingBlockDefaults
      fallback={
        <div className="hn-loading-box" role="status">
          Loading…
        </div>
      }
      renderError={(errors) => {
        const first = errors[0].error;
        const message = first instanceof Error ? first.message : String(first);
        return (
          <div className="hn-error-box" role="alert">
            Failed to load: {message}
          </div>
        );
      }}
    >
      <div className="hn-shell">
        <Header
          viewer={viewer}
          pinnedFolders={folders.filter((folder) => folder.pinnedInNav)}
          onOpenShortcuts={() => {
            setShortcutsOpen(true);
          }}
        />

        <main className="hn-main">
          {viewer?.account !== null &&
            viewer?.account !== undefined &&
            !viewer.account.hnSessionValid && (
              <div className="hn-banner hn-banner-warn" role="status">
                <span>
                  Your Hacker News session expired. Sign in again to vote and
                  reply. Your notes and bookmarks are safe.
                </span>
                <Link to="/login" className="hn-btn">
                  Sign in
                </Link>
              </div>
            )}
          <Outlet />
        </main>

        <footer className="hn-footer">
          Unofficial Hacker News client, not affiliated with Y Combinator |{" "}
          <a
            href="https://news.ycombinator.com"
            rel="noopener noreferrer"
            target="_blank"
          >
            news.ycombinator.com
          </a>
        </footer>

        {shortcutsOpen && (
          <KeyboardHelpDialog open onOpenChange={setShortcutsOpen} />
        )}
      </div>
    </LoadingBlockDefaults>
  );
}
