import {
  ButtonLink,
  ConsoleShell,
  HeaderBar,
  IconButton,
  SidebarGroup,
  SidebarItem,
  State,
  type SidebarLinkProps,
} from "@shepherdjerred/console-ui";
import { InboxIcon, KeyboardIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { Link, Route, Routes, useMatch } from "react-router";
import { BoardPage } from "./pages/board.tsx";
import { FocusedPage } from "./pages/focused.tsx";
import { InboxPage } from "./pages/inbox.tsx";
import { OutlinePage } from "./pages/outline.tsx";
import { CURRENT_APP, SWITCHER_APPS } from "./shell/app-nav.ts";
import { ShellContext } from "./shell/shell-context.tsx";
import { ShortcutSheet } from "./shell/shortcut-sheet.tsx";
import { useShortcuts } from "./shell/shortcuts.ts";
import { themeStore } from "./shell/theme.ts";

function NotFound(): React.JSX.Element {
  return (
    <main id="content" tabIndex={-1}>
      <title>Not found · Artifacts</title>
      <HeaderBar title="Page not found" />
      <State
        kind="empty"
        action={
          <ButtonLink render={<Link to="/" />}>Back to the inbox</ButtonLink>
        }
      >
        There is nothing at this address.
      </State>
    </main>
  );
}

function routerLink(close: (() => void) | undefined) {
  return function renderLink({
    href,
    className,
    "aria-current": ariaCurrent,
    children,
  }: SidebarLinkProps) {
    return (
      <Link
        to={href}
        className={className}
        aria-current={ariaCurrent}
        onClick={close}
      >
        {children}
      </Link>
    );
  };
}

function makeArtifactsNav(inboxActive: boolean) {
  return (close: (() => void) | undefined): React.JSX.Element => (
    <SidebarGroup label="Review">
      <SidebarItem
        href="/"
        label="Inbox"
        icon={InboxIcon}
        current={inboxActive}
        renderLink={routerLink(close)}
      />
    </SidebarGroup>
  );
}

export function App(): React.JSX.Element {
  const [sheet, setSheet] = useState(false);
  const board = useMatch("/b/:slug");
  const focused = useMatch("/a/:artifactId");
  const inbox = useMatch("/");
  // The canvas and the focused view are full-bleed: their own floating nav
  // replaces the shell. The inbox and the outline sit in the console shell.
  const fullBleed = board !== null || focused !== null;
  const shell = useMemo(
    () => ({
      openShortcuts: () => {
        setSheet(true);
      },
    }),
    [],
  );
  useShortcuts([
    {
      key: "?",
      run: () => {
        setSheet((value) => !value);
      },
    },
  ]);
  const openSheet = (): void => {
    setSheet(true);
  };
  const routes = (
    <Routes>
      <Route path="/" element={<InboxPage />} />
      <Route path="/a/:artifactId" element={<FocusedPage />} />
      <Route path="/b/:slug" element={<BoardPage />} />
      <Route path="/b/:slug/outline" element={<OutlinePage />} />
      <Route path="*" element={<NotFound />} />
    </Routes>
  );

  return (
    <ShellContext value={shell}>
      {fullBleed ? (
        <>
          {board?.params.slug === undefined ? (
            <a className="ui-skip-link" href="#content">
              Skip to content
            </a>
          ) : (
            <Link
              className="ui-skip-link"
              to={`/b/${board.params.slug}/outline`}
            >
              Review this board as a list
            </Link>
          )}
          {routes}
        </>
      ) : (
        <ConsoleShell
          app={CURRENT_APP}
          apps={SWITCHER_APPS}
          theme={themeStore}
          skipLinkTarget="#content"
          nav={makeArtifactsNav(inbox !== null)}
          sidebarActions={
            <IconButton
              icon={KeyboardIcon}
              label="Keyboard shortcuts"
              aria-keyshortcuts="?"
              title="Keyboard shortcuts (?)"
              onClick={openSheet}
            />
          }
          topBarActions={
            <button
              type="button"
              className="ui-topbar-btn"
              aria-label="Keyboard shortcuts"
              aria-keyshortcuts="?"
              onClick={openSheet}
            >
              <KeyboardIcon aria-hidden="true" />
            </button>
          }
        >
          {routes}
        </ConsoleShell>
      )}
      <ShortcutSheet
        open={sheet}
        onClose={() => {
          setSheet(false);
        }}
      />
    </ShellContext>
  );
}
