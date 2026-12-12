import { RouterLink, routerHrefLink } from "@shepherdjerred/console-client";
import {
  ButtonLink,
  ConsoleShell,
  HeaderBar,
  IconButton,
  SidebarGroup,
  SidebarItem,
  State,
} from "@shepherdjerred/console-ui";
import {
  Outlet,
  useMatches,
  useParams,
  type AnyRouter,
} from "@tanstack/react-router";
import { InboxIcon, KeyboardIcon } from "lucide-react";
import { useMemo, useState } from "react";
import { z } from "zod";
import { CURRENT_APP, SWITCHER_APPS } from "./shell/app-nav.ts";
import { ShellContext } from "./shell/shell-context.tsx";
import { ShortcutSheet } from "./shell/shortcut-sheet.tsx";
import { useShortcuts } from "./shell/shortcuts.ts";
import { themeStore } from "./shell/theme.ts";

/** The route ids of the full-bleed pages and the inbox. */
export const ROUTE = {
  inbox: "/",
  focused: "/a/$artifactId",
  board: "/b/$slug",
  outline: "/b/$slug/outline",
} as const;

const ShellParamsSchema = z.object({ slug: z.string().optional() });
const RouteIdSchema = z.string().optional();

export function NotFound(): React.JSX.Element {
  return (
    <main id="content" tabIndex={-1}>
      <title>Not found · Artifacts</title>
      <HeaderBar title="Page not found" />
      <State
        kind="empty"
        action={
          <ButtonLink render={<RouterLink href="/" />}>
            Back to the inbox
          </ButtonLink>
        }
      >
        There is nothing at this address.
      </State>
    </main>
  );
}

/**
 * The root route's layout. The canvas and the focused view are full-bleed:
 * their own floating nav replaces the shell. The inbox, the outline and the
 * not-found page sit in the console shell.
 */
export function App(): React.JSX.Element {
  const [sheet, setSheet] = useState(false);
  // The deepest matched route; the tree is not registered globally.
  const leaf = useMatches<AnyRouter, string | undefined>({
    select: (matches) => RouteIdSchema.parse(matches.at(-1)?.routeId),
  });
  const { slug } = ShellParamsSchema.parse(useParams({ strict: false }));
  const board = leaf === ROUTE.board;
  const fullBleed = board || leaf === ROUTE.focused;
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

  return (
    <ShellContext value={shell}>
      {fullBleed ? (
        <>
          {board && slug !== undefined ? (
            <RouterLink className="ui-skip-link" href={`/b/${slug}/outline`}>
              Review this board as a list
            </RouterLink>
          ) : (
            <a className="ui-skip-link" href="#content">
              Skip to content
            </a>
          )}
          <Outlet />
        </>
      ) : (
        <ConsoleShell
          app={CURRENT_APP}
          apps={SWITCHER_APPS}
          theme={themeStore}
          skipLinkTarget="#content"
          nav={(close) => (
            <SidebarGroup label="Review">
              <SidebarItem
                href="/"
                label="Inbox"
                icon={InboxIcon}
                current={leaf === ROUTE.inbox}
                renderLink={(props) =>
                  routerHrefLink({
                    ...props,
                    ...(close === undefined ? {} : { onClick: close }),
                  })
                }
              />
            </SidebarGroup>
          )}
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
          <Outlet />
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
