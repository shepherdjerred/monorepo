import { ConsoleShell } from "@shepherdjerred/console-ui";
import { Outlet } from "@tanstack/react-router";

import { Changes } from "./changes.tsx";
import type { ResolvedNavGroup } from "./platform/module.ts";
import { CommandPalette, paletteStore } from "./platform/palette.tsx";
import {
  CURRENT_APP,
  NAV_LABEL,
  NavGroups,
  SEARCH_LABEL,
  SWITCHER_APPS,
} from "./shell-nav.tsx";
import { themeStore } from "./theme.ts";

function makeShellNav(
  groups: readonly ResolvedNavGroup[],
): (close?: () => void) => React.JSX.Element {
  return (close) => <NavGroups groups={groups} close={close} />;
}

/**
 * The app frame around every page: the shared console shell (a quiet
 * sidebar beside an inset panel), or a top bar with a navigation drawer at
 * phone width. Each page renders its own `<main>`, so the content container
 * inside the panel is a plain element. The document scrolls, never the panel.
 */
export function Shell({
  groups,
}: {
  readonly groups: readonly ResolvedNavGroup[];
}): React.JSX.Element {
  return (
    <>
      <Changes />
      <CommandPalette />
      <ConsoleShell
        app={CURRENT_APP}
        apps={SWITCHER_APPS}
        navLabel={NAV_LABEL}
        theme={themeStore}
        palette={{ store: paletteStore, label: SEARCH_LABEL }}
        skipLinkTarget="#content"
        nav={makeShellNav(groups)}
      >
        <div className="app-content" id="content" tabIndex={-1}>
          <Outlet />
        </div>
      </ConsoleShell>
    </>
  );
}
