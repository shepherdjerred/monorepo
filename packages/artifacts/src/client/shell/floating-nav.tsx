import { Menu } from "@base-ui/react/menu";
import {
  AppSwitcher,
  IconButton,
  THEME_ICON,
  nextThemePreference,
} from "@shepherdjerred/console-ui";
import { KeyboardIcon, MoreHorizontalIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { useRouter } from "@tanstack/react-router";
import { CURRENT_APP, SWITCHER_APPS } from "./app-nav.ts";
import { useShell } from "./shell-context.tsx";
import { themeStore } from "./theme.ts";

export type NavMenuItem = {
  readonly key: string;
  readonly label: string;
  /** An in-app route; the menu navigates to it. */
  readonly to?: string;
  readonly onSelect?: () => void;
};

/** The theme switch: names the current theme and the next. */
function ThemeSwitch(): React.JSX.Element {
  const preference = themeStore.useThemePreference();
  const next = nextThemePreference(preference);
  return (
    <IconButton
      className="ar-fnav-end"
      icon={THEME_ICON[preference]}
      label={`Theme: ${preference}. Switch to ${next}.`}
      title={`Theme: ${preference}`}
      onClick={() => {
        themeStore.setThemePreference(next);
      }}
    />
  );
}

/** The gap kept between the pill's bottom edge and the content below it. */
const NAV_GAP = 8;

/**
 * Publishes how far down the pill reaches as `--ar-inset-top` (its bottom edge
 * plus a small gap), kept current as the pill wraps or resizes, so a page whose
 * content must not sit under the pill (the focused view) can start below it.
 * The canvas does not read it: its frames pass under the pill on purpose.
 */
function useNavInset(ref: React.RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const root = document.documentElement;
    const publish = (): void => {
      const { bottom } = element.getBoundingClientRect();
      root.style.setProperty(
        "--ar-inset-top",
        `${String(Math.ceil(bottom + NAV_GAP))}px`,
      );
    };
    publish();
    const observer = new ResizeObserver(publish);
    observer.observe(element);
    return () => {
      observer.disconnect();
      root.style.removeProperty("--ar-inset-top");
    };
  }, [ref]);
}

/**
 * The shell's top bar and the page's own header as one floating pill at the
 * top left: the workspace switcher and Inbox the bar had, then the page's
 * title and actions, then the keyboard and theme buttons. On a phone it keeps
 * the app mark and the title and moves the rest into an overflow menu.
 */
export function FloatingNav({
  lead,
  actions,
  menu,
}: {
  /** The page's title (and crumbs): the one place a heading lives. */
  readonly lead: React.ReactNode;
  /** Page actions shown inline: List view, the version select, Open raw. */
  readonly actions?: React.ReactNode;
  /** The same actions as overflow menu items for a narrow screen. */
  readonly menu: readonly NavMenuItem[];
}): React.JSX.Element {
  const { openShortcuts } = useShell();
  const router = useRouter();
  const pill = useRef<HTMLDivElement>(null);
  useNavInset(pill);
  return (
    <div className="ar-fnav" data-testid="floating-nav" ref={pill}>
      <AppSwitcher current={CURRENT_APP} apps={SWITCHER_APPS} />
      <nav aria-label="Workspace" className="ar-fnav-links">
        <RouterLink href="/">Inbox</RouterLink>
      </nav>
      <span className="ar-fnav-sep" aria-hidden="true" />
      <div className="ar-fnav-lead">{lead}</div>
      {actions === undefined ? null : (
        <div className="ar-fnav-actions">{actions}</div>
      )}
      <span className="ar-fnav-sep ar-fnav-end" aria-hidden="true" />
      <IconButton
        className="ar-fnav-end"
        icon={KeyboardIcon}
        label="Keyboard shortcuts"
        aria-keyshortcuts="?"
        title="Keyboard shortcuts (?)"
        onClick={openShortcuts}
      />
      <ThemeSwitch />
      <Menu.Root>
        <Menu.Trigger className="ui-icon-btn ar-fnav-more" aria-label="More">
          <MoreHorizontalIcon aria-hidden="true" />
        </Menu.Trigger>
        <Menu.Portal>
          <Menu.Positioner className="ui-menu-positioner" sideOffset={4}>
            <Menu.Popup className="ui-menu">
              <Menu.Item
                className="ui-menu-item"
                onClick={() => {
                  void router.navigate({ href: "/" });
                }}
              >
                Inbox
              </Menu.Item>
              {menu.map((item) => (
                <Menu.Item
                  key={item.key}
                  className="ui-menu-item"
                  onClick={() => {
                    if (item.to !== undefined) {
                      void router.navigate({ href: item.to });
                    }
                    item.onSelect?.();
                  }}
                >
                  {item.label}
                </Menu.Item>
              ))}
              <Menu.Item className="ui-menu-item" onClick={openShortcuts}>
                Keyboard shortcuts
              </Menu.Item>
            </Menu.Popup>
          </Menu.Positioner>
        </Menu.Portal>
      </Menu.Root>
    </div>
  );
}
