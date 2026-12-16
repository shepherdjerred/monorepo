import {
  useCallback,
  useEffect,
  useState,
  useSyncExternalStore,
  type MouseEvent,
  type ReactNode,
} from "react";
import type { AppSwitcherEntry } from "@shepherdjerred/console-ui/components/shell/app-switcher.tsx";
import type { CommandPaletteStore } from "@shepherdjerred/console-ui/components/command-palette.tsx";
import { isEditableTarget } from "@shepherdjerred/console-ui/components/feedback/use-search-shortcut.ts";
import { PhoneNav } from "@shepherdjerred/console-ui/components/shell/phone-nav.tsx";
import { PlatformRail } from "@shepherdjerred/console-ui/components/shell/platform-rail.tsx";
import {
  DEFAULT_PLATFORM_SURFACES,
  type PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";
import {
  inferCurrentAppId,
  type RailStatusMap,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces.ts";
import { ShellFrame } from "@shepherdjerred/console-ui/components/shell/shell-frame.tsx";
import { Sidebar } from "@shepherdjerred/console-ui/components/shell/sidebar.tsx";
import { ICONS } from "@shepherdjerred/console-ui/icons.ts";
import type { PageType } from "@shepherdjerred/console-ui/page-type.ts";
import type { ThemeStore } from "@shepherdjerred/console-ui/theme.ts";

const SearchIcon = ICONS.search;

/** Per-origin localStorage key persisting desktop sidebar collapse state. */
export const SIDEBAR_COLLAPSED_STORAGE_KEY = "ops-sidebar-collapsed";

export type ConsoleShellProps = {
  /** The app on screen: its name and 1–2 char mark. */
  readonly app: { readonly label: string; readonly mark: string };
  /**
   * Canonical operator console id (e.g. `"hub"`, `"tracker"`, `"delivery"`).
   * Inferred cleanly from `app.label` when omitted so existing consoles remain
   * compatible.
   */
  readonly currentAppId?: string;
  /**
   * Legacy switcher entries kept for backward compatibility while consoles
   * migrate to `surfaces={PLATFORM_SURFACES}`.
   */
  readonly apps?: readonly AppSwitcherEntry[];
  /**
   * Platform surface inventory driving the 48px rail and All-consoles popover;
   * defaults to `DEFAULT_PLATFORM_SURFACES`.
   */
  readonly surfaces?: PlatformSurfaces;
  /** Optional non-blocking status dots keyed by console id. */
  readonly railStatus?: RailStatusMap;
  /**
   * Initial sidebar collapse state when no per-origin preference is stored
   * (e.g. `true` for full-bleed workspace views).
   */
  readonly defaultSidebarCollapsed?: boolean;
  /** Preserves full-bleed workspace mode (e.g. `pageType="workspace"`). */
  readonly pageType?: PageType;
  /**
   * The navigation, declared once: `SidebarGroup`s of `SidebarItem`s. It is
   * drawn in the sidebar and, below the sidebar breakpoint, in the drawer,
   * which passes `close` so a followed link can shut it.
   */
  readonly nav: (close?: () => void) => ReactNode;
  /** Accessible name of the navigation landmark; defaults to "Primary". */
  readonly navLabel?: string;
  readonly theme: ThemeStore;
  /**
   * The app's command palette: adds its search trigger to the sidebar and the
   * mobile top bar, and closes the drawer when the palette opens. The app
   * renders the `ConsoleCommandPalette` / `CommandPalette` itself.
   */
  readonly palette?: {
    readonly store: CommandPaletteStore;
    readonly label: string;
  };
  /**
   * Pinned at the bottom of the sidebar, and above the theme row in the mobile
   * drawer. As a function it receives the drawer's `close` (`undefined` in the
   * sidebar).
   */
  readonly sidebarFooter?: ReactNode | ((close?: () => void) => ReactNode);
  /**
   * Actions in the desktop sidebar header, after the app title/slug, the
   * counterpart of `topBarActions` on a phone.
   */
  readonly sidebarActions?: ReactNode;
  /** Extra icon buttons in the phone top bar, before the theme switch. */
  readonly topBarActions?: ReactNode;
  /** Selector of the element the skip link focuses; defaults to `#main`. */
  readonly skipLinkTarget?: string;
  /** Total service count shown in the All-consoles directory footer (default 42). */
  readonly totalServiceCount?: number;
  /** The page, usually a `<main id="main">` holding a `HeaderBar`. */
  readonly children: ReactNode;
};

function ignore(): void {
  // Without a palette there is nothing to unsubscribe from.
}

function subscribeToNothing(): () => void {
  return ignore;
}

function closed(): boolean {
  return false;
}

function readSidebarCollapsed(defaultValue: boolean): boolean {
  try {
    const stored = globalThis.localStorage.getItem(
      SIDEBAR_COLLAPSED_STORAGE_KEY,
    );
    if (stored === "true") return true;
    if (stored === "false") return false;
  } catch {
    // Private browsing or blocked storage falls back to defaultValue.
  }
  return defaultValue;
}

function writeSidebarCollapsed(collapsed: boolean): void {
  try {
    globalThis.localStorage.setItem(
      SIDEBAR_COLLAPSED_STORAGE_KEY,
      collapsed ? "true" : "false",
    );
  } catch {
    // Ignore storage failures.
  }
}

function useSidebarCollapsedState(defaultSidebarCollapsed: boolean): {
  readonly sidebarCollapsed: boolean;
  readonly toggleSidebar: () => void;
} {
  const [sidebarCollapsed, setSidebarCollapsed] = useState<boolean>(() =>
    readSidebarCollapsed(defaultSidebarCollapsed),
  );

  const toggleSidebar = useCallback((): void => {
    setSidebarCollapsed((current) => {
      const next = !current;
      writeSidebarCollapsed(next);
      return next;
    });
  }, []);

  useEffect(() => {
    const onKeyDown = (event: globalThis.KeyboardEvent): void => {
      if (
        event.key !== "[" ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.defaultPrevented ||
        isEditableTarget(event.target)
      ) {
        return;
      }
      event.preventDefault();
      toggleSidebar();
    };
    globalThis.addEventListener("keydown", onKeyDown);
    return () => {
      globalThis.removeEventListener("keydown", onKeyDown);
    };
  }, [toggleSidebar]);

  return { sidebarCollapsed, toggleSidebar };
}

/** Focuses the target without adding the fragment to the URL and history. */
function skipTo(selector: string, event: MouseEvent<HTMLAnchorElement>): void {
  const target = globalThis.document.querySelector<HTMLElement>(selector);
  if (target === null) return;
  event.preventDefault();
  if (!target.hasAttribute("tabindex")) target.tabIndex = -1;
  target.focus();
}

function SidebarSearchTrigger({
  palette,
}: {
  readonly palette: ConsoleShellProps["palette"];
}): React.JSX.Element | null {
  if (palette === undefined) return null;
  return (
    <button
      type="button"
      className="ui-side-search"
      aria-keyshortcuts="Meta+K Control+K"
      onClick={() => {
        palette.store.setOpen(true);
      }}
    >
      <SearchIcon className="ui-side-search-icon" aria-hidden="true" />
      <span className="ui-side-search-text">{palette.label}</span>
      <kbd className="ui-kbd ui-side-search-kbd" aria-hidden="true">
        ⌘K
      </kbd>
    </button>
  );
}

function TopBarPaletteButton({
  palette,
}: {
  readonly palette: ConsoleShellProps["palette"];
}): React.JSX.Element | null {
  if (palette === undefined) return null;
  return (
    <button
      type="button"
      className="ui-topbar-btn"
      aria-label={palette.label}
      aria-keyshortcuts="Meta+K Control+K"
      onClick={() => {
        palette.store.setOpen(true);
      }}
    >
      <SearchIcon aria-hidden="true" />
    </button>
  );
}

/**
 * Option A platform shell frame:
 * - Skip link to `#main`
 * - Desktop (`> 900px`): 48px `PlatformRail` + collapsible 212px `Sidebar`
 *   (toggled via rail button or `[` shortcut, persisted in
 *   `localStorage["ops-sidebar-collapsed"]`) beside the inset content panel
 * - Mobile (`<= 900px`): compact 48px `PhoneNav` top bar and unified slide-out
 *   drawer with pinned-console strip, app nav, All switcher, and theme row.
 */
export function ConsoleShell({
  app,
  currentAppId,
  surfaces = DEFAULT_PLATFORM_SURFACES,
  railStatus,
  defaultSidebarCollapsed = false,
  pageType,
  nav,
  navLabel = "Primary",
  theme,
  palette,
  sidebarFooter,
  sidebarActions,
  topBarActions,
  skipLinkTarget = "#main",
  totalServiceCount = 42,
  children,
}: ConsoleShellProps): React.JSX.Element {
  const resolvedAppId = currentAppId ?? inferCurrentAppId(app.label, surfaces);
  const { sidebarCollapsed, toggleSidebar } = useSidebarCollapsedState(
    defaultSidebarCollapsed,
  );

  const store = palette?.store;
  const paletteOpen = useSyncExternalStore(
    store?.subscribe ?? subscribeToNothing,
    store?.isOpen ?? closed,
    store?.isOpen ?? closed,
  );
  const footer = (close?: () => void): ReactNode =>
    typeof sidebarFooter === "function" ? sidebarFooter(close) : sidebarFooter;

  return (
    <>
      <a
        className="ui-skip-link"
        href={skipLinkTarget}
        onClick={(event) => {
          skipTo(skipLinkTarget, event);
        }}
      >
        Skip to content
      </a>
      <PhoneNav
        mark={app.mark}
        brand={app.label}
        currentAppId={resolvedAppId}
        surfaces={surfaces}
        navLabel={navLabel}
        theme={theme}
        forceClosed={paletteOpen}
        totalServiceCount={totalServiceCount}
        footer={sidebarFooter === undefined ? undefined : footer}
        actions={
          <>
            <TopBarPaletteButton palette={palette} />
            {topBarActions}
          </>
        }
      >
        {(close) => nav(close)}
      </PhoneNav>
      <ShellFrame
        sidebarCollapsed={sidebarCollapsed}
        {...(pageType === undefined ? {} : { pageType })}
        rail={
          <PlatformRail
            currentAppId={resolvedAppId}
            surfaces={surfaces}
            theme={theme}
            sidebarCollapsed={sidebarCollapsed}
            onToggleSidebar={toggleSidebar}
            totalServiceCount={totalServiceCount}
            {...(railStatus === undefined ? {} : { railStatus })}
          />
        }
        sidebar={
          <Sidebar
            label={app.label}
            navLabel={navLabel}
            top={
              <div className="ui-side-head">
                <span className="ui-side-name">{app.label}</span>
                <span className="ui-side-slug">{resolvedAppId}</span>
                {sidebarActions === undefined ? null : (
                  <div className="ui-side-actions">{sidebarActions}</div>
                )}
              </div>
            }
            search={<SidebarSearchTrigger palette={palette} />}
            footer={sidebarFooter === undefined ? undefined : footer()}
          >
            {nav()}
          </Sidebar>
        }
      >
        {children}
      </ShellFrame>
    </>
  );
}
