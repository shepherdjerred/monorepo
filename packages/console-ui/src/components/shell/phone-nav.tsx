import { Dialog } from "@base-ui/react/dialog";
import { ChevronDownIcon, ExternalLinkIcon } from "lucide-react";
import { useState, useSyncExternalStore, type ReactNode } from "react";
import { useSwitcherConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import {
  DEFAULT_PLATFORM_SURFACES,
  type PlatformSurfaces,
} from "@shepherdjerred/console-ui/components/shell/platform-surfaces-data.ts";
import { ThemeRow } from "@shepherdjerred/console-ui/components/shell/theme-row.tsx";
import { ICONS, THEME_ICON } from "@shepherdjerred/console-ui/icons.ts";
import {
  nextThemePreference,
  type ThemeStore,
} from "@shepherdjerred/console-ui/theme.ts";
import { SIDEBAR_QUERY } from "@shepherdjerred/console-ui/tokens.ts";

const MenuIcon = ICONS.menu;
const CloseIcon = ICONS.close;

function subscribeToSidebarQuery(onChange: () => void): () => void {
  const query = globalThis.matchMedia(SIDEBAR_QUERY);
  query.addEventListener("change", onChange);
  return () => {
    query.removeEventListener("change", onChange);
  };
}

function sidebarShows(): boolean {
  return globalThis.matchMedia(SIDEBAR_QUERY).matches;
}

/** The top bar's theme switch: names the current theme and the next. */
export function ThemeButton({
  store,
}: {
  readonly store: ThemeStore;
}): React.JSX.Element {
  const preference = store.useThemePreference();
  const next = nextThemePreference(preference);
  const Icon = THEME_ICON[preference];
  return (
    <button
      className="ui-topbar-btn"
      type="button"
      aria-label={`Theme: ${preference}. Switch to ${next}.`}
      title={`Theme: ${preference}`}
      onClick={() => {
        store.setThemePreference(next);
      }}
    >
      <Icon aria-hidden="true" />
    </button>
  );
}

export type PhoneNavProps = {
  /** Optional custom topbar brand element; defaults to app mark + brand label. */
  readonly switcher?: ReactNode;
  /** The app's 1-2 character mark shown in the mobile top bar. */
  readonly mark?: string;
  /** The app's name at the top of the bar and drawer. */
  readonly brand: string;
  /** Active operator console id for highlighting the mobile console strip. */
  readonly currentAppId?: string;
  /** Platform surface inventory for the drawer's pinned strip and All switcher. */
  readonly surfaces?: PlatformSurfaces;
  /** Accessible name of the drawer's navigation landmark. */
  readonly navLabel: string;
  /** Icon buttons between the brand and the theme toggle, e.g. ⌘K search. */
  readonly actions?: ReactNode;
  readonly theme: ThemeStore;
  /** Pinned to the bottom of the drawer; call `close` when a link is followed. */
  readonly footer?: ((close: () => void) => ReactNode) | undefined;
  /** Closes the drawer while true, e.g. while the command palette is open. */
  readonly forceClosed?: boolean;
  /** Total service count shown in the drawer footer directory link (default 42). */
  readonly totalServiceCount?: number;
  /** The drawer's navigation groups; call `close` when a link is followed. */
  readonly children: (close: () => void) => ReactNode;
};

/**
 * Option A navigation below the sidebar breakpoint (`<= 900px`): a 48px sticky
 * top bar (Menu, app mark/title, ⌘K + actions, theme toggle) that opens a
 * unified modal drawer containing a horizontally scrollable pinned-console
 * strip, the app-local navigation, a collapsible All-consoles/Personal/Tools
 * switcher, and the theme row.
 */
export function PhoneNav({
  switcher,
  mark,
  brand,
  currentAppId,
  surfaces = DEFAULT_PLATFORM_SURFACES,
  navLabel,
  actions,
  theme,
  footer,
  forceClosed = false,
  totalServiceCount = 42,
  children,
}: PhoneNavProps): React.JSX.Element {
  const [open, setOpen] = useState(false);
  const [allExpanded, setAllExpanded] = useState(false);
  const wide = useSyncExternalStore(
    subscribeToSidebarQuery,
    sidebarShows,
    () => false,
  );
  const effectiveOpen = open && !wide && !forceClosed;

  const close = (): void => {
    setOpen(false);
  };

  const consoles = useSwitcherConsoles(surfaces);
  const primaryConsoles = consoles.filter((entry) => entry.primaryRail);
  const hubHost = (
    primaryConsoles[0]?.host ?? "https://hub.tailnet-1a49.ts.net"
  ).replace(/\/+$/u, "");

  return (
    <Dialog.Root
      open={effectiveOpen}
      onOpenChange={(nextOpen) => {
        setOpen(nextOpen && !wide && !forceClosed);
      }}
    >
      <header className="ui-topbar">
        <Dialog.Trigger className="ui-topbar-btn" aria-label="Open navigation">
          <MenuIcon aria-hidden="true" />
        </Dialog.Trigger>
        {switcher ?? (
          <div className="ui-topbar-brand">
            {mark === undefined ? null : (
              <span className="ui-workspace-mark" aria-hidden="true">
                {mark}
              </span>
            )}
            <span className="ui-topbar-title">{brand}</span>
          </div>
        )}
        <div className="ui-topbar-actions">
          {actions}
          <ThemeButton store={theme} />
        </div>
      </header>
      <Dialog.Portal>
        <Dialog.Backdrop className="ui-drawer-backdrop" />
        <Dialog.Popup className="ui-drawer">
          <div className="ui-drawer-head">
            <Dialog.Title className="ui-sr-only">Navigation</Dialog.Title>
            <span className="ui-drawer-brand">{brand}</span>
            <Dialog.Close
              className="ui-topbar-btn"
              aria-label="Close navigation"
            >
              <CloseIcon aria-hidden="true" />
            </Dialog.Close>
          </div>
          <div
            className="ui-drawer-strip"
            role="region"
            aria-label="Pinned consoles"
          >
            {primaryConsoles.map((entry) => (
              <a
                key={entry.id}
                href={entry.host}
                className="ui-drawer-pill"
                aria-current={entry.id === currentAppId ? "page" : undefined}
                onClick={close}
              >
                <span className="ui-drawer-pill-mark" aria-hidden="true">
                  {entry.mark}
                </span>
                <span>{entry.label}</span>
              </a>
            ))}
          </div>
          <nav className="ui-nav" aria-label={navLabel}>
            {children(close)}
          </nav>
          <div className="ui-drawer-switcher">
            <button
              type="button"
              className="ui-drawer-switcher-toggle"
              aria-expanded={allExpanded}
              onClick={() => {
                setAllExpanded((current) => !current);
              }}
            >
              <span>All consoles ({String(consoles.length)})</span>
              <ChevronDownIcon
                className="ui-drawer-switcher-chevron"
                data-open={allExpanded ? "true" : undefined}
                aria-hidden="true"
              />
            </button>
            {allExpanded ? (
              <div className="ui-drawer-switcher-body">
                <p className="ui-rail-pop-heading">
                  Consoles ({String(consoles.length)})
                </p>
                <div className="ui-rail-pop-grid">
                  {consoles.map((entry) => (
                    <a
                      key={entry.id}
                      href={entry.host}
                      className="ui-rail-pop-link"
                      aria-current={
                        entry.id === currentAppId ? "page" : undefined
                      }
                      onClick={close}
                    >
                      <span className="ui-rail-pop-mark" aria-hidden="true">
                        {entry.mark}
                      </span>
                      <span className="ui-rail-pop-label">{entry.label}</span>
                    </a>
                  ))}
                </div>
                <p className="ui-rail-pop-heading">
                  Personal ({String(surfaces.personalApps.length)})
                </p>
                <div className="ui-rail-pop-grid">
                  {surfaces.personalApps.map((entry) => (
                    <a
                      key={entry.id}
                      href={entry.host}
                      className="ui-rail-pop-link"
                      onClick={close}
                    >
                      <span className="ui-rail-pop-mark" aria-hidden="true">
                        {entry.mark}
                      </span>
                      <span className="ui-rail-pop-label">{entry.label}</span>
                    </a>
                  ))}
                </div>
                <p className="ui-rail-pop-heading">
                  Tools ({String(surfaces.externalTools.length)})
                </p>
                <div className="ui-rail-pop-grid">
                  {surfaces.externalTools.map((entry) => (
                    <a
                      key={entry.id}
                      href={entry.host}
                      className="ui-rail-pop-link"
                      target="_blank"
                      rel="noreferrer"
                      onClick={close}
                    >
                      <span className="ui-rail-pop-label">{entry.label}</span>
                      <ExternalLinkIcon
                        className="ui-rail-pop-ext"
                        aria-hidden="true"
                      />
                    </a>
                  ))}
                </div>
                <a
                  href={`${hubHost}/services`}
                  className="ui-rail-pop-all"
                  onClick={close}
                >
                  <span>All {String(totalServiceCount)} Services</span>
                  <ExternalLinkIcon
                    className="ui-rail-pop-ext"
                    aria-hidden="true"
                  />
                </a>
              </div>
            ) : null}
          </div>
          <div className="ui-drawer-foot">
            {footer === undefined ? null : footer(close)}
            <ThemeRow store={theme} />
          </div>
        </Dialog.Popup>
      </Dialog.Portal>
    </Dialog.Root>
  );
}
