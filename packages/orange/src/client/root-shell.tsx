import { useEffect, useMemo, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, Outlet, useNavigate } from "@tanstack/react-router";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import type {
  SearchQueryInput,
  ThemePreference,
  ViewerState,
} from "@shepherdjerred/orange/shared/types.ts";
import { Header } from "./components/header.tsx";
import { KeyboardHelpDialog } from "./components/keyboard-help-dialog.tsx";
import { trackOrangeEvent } from "./lib/analytics.ts";
import { useKeyboardShortcuts } from "./lib/keyboard.ts";
import {
  applyThemePreference,
  readStoredTheme,
  subscribeThemeStorage,
} from "./lib/theme.ts";
import { useTRPC } from "./lib/trpc.ts";

export const DEFAULT_SEARCH_ROUTE: SearchQueryInput = {
  q: "",
  type: "story",
  sort: "relevance",
  range: "all",
  page: 0,
};

export function useViewerState(): ViewerState | undefined {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.auth.me.queryOptions(undefined, { staleTime: 30_000 }),
  );
  return query.data;
}

export function RootShell() {
  const viewer = useViewerState();
  const navigate = useNavigate();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [, setTheme] = useState<ThemePreference>(() => readStoredTheme());

  useEffect(() => {
    const accountTheme = viewer?.account?.preferences.theme;
    if (
      accountTheme !== undefined &&
      accountTheme !== "system" &&
      readStoredTheme() === "system"
    ) {
      applyThemePreference(accountTheme);
      setTheme(accountTheme);
    }
  }, [viewer?.account?.preferences.theme]);

  useEffect(() => subscribeThemeStorage(setTheme), []);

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
                  Your Hacker News session expired — your 1P notes &amp;
                  bookmarks remain intact, but upvotes and replies need a fresh
                  login.
                </span>
                <Link to="/login" className="hn-btn hn-btn-primary">
                  Re-authenticate
                </Link>
              </div>
            )}
          <Outlet />
        </main>

        <footer className="hn-footer">
          <div className="hn-footer-links">
            <Link to="/chrono" search={{ filter: undefined }}>
              Chrono
            </Link>
            <span aria-hidden="true">|</span>
            <Link to="/front" search={{ day: undefined, page: 1 }}>
              Past
            </Link>
            <span aria-hidden="true">|</span>
            <Link to="/search" search={DEFAULT_SEARCH_ROUTE}>
              Search
            </Link>
            <span aria-hidden="true">|</span>
            <Link to="/notes">Notes &amp; Filters</Link>
            <span aria-hidden="true">|</span>
            <Link to="/settings">Settings</Link>
            <span aria-hidden="true">|</span>
            <a
              href="https://news.ycombinator.com"
              rel="noopener noreferrer"
              target="_blank"
            >
              news.ycombinator.com
            </a>
          </div>
          <div>
            Orange — unofficial client for Hacker News · not affiliated with Y
            Combinator · press <code>?</code> for shortcuts
          </div>
        </footer>

        <KeyboardHelpDialog
          open={shortcutsOpen}
          onOpenChange={setShortcutsOpen}
        />
      </div>
    </LoadingBlockDefaults>
  );
}
