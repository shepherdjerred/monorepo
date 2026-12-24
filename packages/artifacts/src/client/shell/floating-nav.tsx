import { Menu } from "@base-ui/react/menu";
import { AppSwitcher, IconButton } from "@shepherdjerred/console-ui";
import { KeyboardIcon, MoreHorizontalIcon } from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { RouterLink } from "@shepherdjerred/console-client";
import { useNavigate } from "@tanstack/react-router";
import { CURRENT_APP, useSwitcherApps } from "./app-nav.ts";
import { useShell } from "./shell-context.tsx";

export type NavMenuItem = {
  readonly key: string;
  readonly label: string;
  /** An in-app route; the menu navigates to it. */
  readonly to?: string;
  readonly onSelect?: () => void;
};

/** The gap kept between the pill's bottom edge and the content below it. */
const NAV_GAP = 8;

/**
 * Publishes how far down the pill reaches as `--ar-inset-top` relative to its
 * workspace container (never double-counting mobile PhoneNav), so the focused
 * viewer starts cleanly below the pill on both desktop and mobile.
 */
function useNavInset(ref: React.RefObject<HTMLElement | null>): void {
  useLayoutEffect(() => {
    const element = ref.current;
    if (element === null) return;
    const root = document.documentElement;
    const publish = (): void => {
      const { bottom } = element.getBoundingClientRect();
      const parentTop =
        element.offsetParent instanceof HTMLElement
          ? element.offsetParent.getBoundingClientRect().top
          : 0;
      root.style.setProperty(
        "--ar-inset-top",
        `${String(Math.ceil(bottom - parentTop + NAV_GAP))}px`,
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
  const apps = useSwitcherApps();
  const navigate = useNavigate();
  const pill = useRef<HTMLDivElement>(null);
  useNavInset(pill);
  return (
    <div className="ar-fnav" data-testid="floating-nav" ref={pill}>
      <span className="ar-fnav-switcher">
        <AppSwitcher current={CURRENT_APP} apps={apps} />
      </span>
      <nav aria-label="Workspace" className="ar-fnav-links">
        <RouterLink href="/">Inbox</RouterLink>
      </nav>
      <span className="ar-fnav-sep ar-fnav-desktop-sep" aria-hidden="true" />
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
                  void navigate({ href: "/" });
                }}
              >
                Inbox
              </Menu.Item>
              {menu.map((item) => (
                <Menu.Item
                  key={item.key}
                  className="ui-menu-item"
                  onClick={() => {
                    if (item.to !== undefined) void navigate({ href: item.to });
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
