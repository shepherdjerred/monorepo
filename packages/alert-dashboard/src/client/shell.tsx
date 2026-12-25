import {
  RAIL_STATUS_TIMEOUT_MS,
  type HubRailStatusEntry,
} from "@shepherdjerred/console-client/hub-search";
import { ConsoleShell, type RailStatusMap } from "@shepherdjerred/console-ui";
import { hiddenConsoles } from "@shepherdjerred/console-ui/components/shell/hidden-consoles.ts";
import { PLATFORM_SURFACES } from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";
import { Outlet } from "@tanstack/react-router";

import { QuickCreateIssueDialog } from "#modules/tracker/quick-create-dialog.tsx";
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
import { useTRPC, useTRPCClient } from "./trpc.ts";

function makeShellNav(
  groups: readonly ResolvedNavGroup[],
): (close?: () => void) => React.JSX.Element {
  return (close) => <NavGroups groups={groups} close={close} />;
}

function toRailStatusMap(
  raw: Readonly<Record<string, HubRailStatusEntry>> | undefined,
): RailStatusMap | undefined {
  if (raw === undefined) return undefined;
  return Object.fromEntries(
    Object.entries(raw).map(([key, entry]) => [
      key,
      {
        tone: entry.tone,
        ...(entry.count === undefined ? {} : { count: entry.count }),
        ...(entry.label === undefined ? {} : { label: entry.label }),
      },
    ]),
  );
}

/**
 * The app frame around every page: Option A `ConsoleShell` (48px platform icon
 * rail + collapsible 212px sidebar beside the inset panel, or a 48px top bar
 * with slide-out drawer at phone width). Each page renders its own `<main>`,
 * so the content container inside the panel is a plain element.
 */
export function Shell({
  groups,
}: {
  readonly groups: readonly ResolvedNavGroup[];
}): React.JSX.Element {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const railStatus = useQuery({
    queryKey: trpc.search.railStatus.queryKey(),
    queryFn: async ({ signal }) => {
      try {
        const rail = await client.search.railStatus.query(undefined, {
          signal: AbortSignal.any([
            signal,
            AbortSignal.timeout(RAIL_STATUS_TIMEOUT_MS),
          ]),
        });
        hiddenConsoles.set(rail.hiddenConsoles ?? []);
        return rail;
      } catch (error) {
        // A cancelled request says nothing about Hub.
        if (!signal.aborted) hiddenConsoles.keepRecent();
        throw error;
      }
    },
    staleTime: 30_000,
    retry: false,
  });
  const mappedRailStatus = toRailStatusMap(railStatus.data?.consoles);

  return (
    <>
      <Changes />
      <CommandPalette />
      <QuickCreateIssueDialog />
      <ConsoleShell
        app={CURRENT_APP}
        currentAppId="hub"
        apps={SWITCHER_APPS}
        surfaces={PLATFORM_SURFACES}
        {...(mappedRailStatus === undefined
          ? {}
          : { railStatus: mappedRailStatus })}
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
