import type { ReactNode } from "react";
import {
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  type SidebarLinkProps,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { useHubRailStatus } from "@shepherdjerred/console-client";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { RouterLink } from "./router.tsx";
import {
  deploymentPath,
  sidebarEntries,
  splitDeploymentId,
  type Route,
  type SidebarEntry,
} from "./model.ts";
import { deploymentIcon, VIEWS, type View } from "./nav.ts";
import { PALETTE_LABEL, paletteStore } from "./palette.tsx";

const APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

const CURRENT_APP = { label: "Flags", mark: "F" };
const NAV_LABEL = "Flags navigation";

function hrefOf(id: string): string {
  const [catalog, stage] = id.split("/");
  return catalog === undefined || stage === undefined
    ? "/"
    : deploymentPath(catalog, stage);
}

/**
 * A sidebar row that navigates in the page instead of reloading it. The
 * drawer passes `onNavigate` so following a link closes it.
 */
export function renderRouterLink(onNavigate: (() => void) | undefined) {
  return ({ href, ...props }: SidebarLinkProps): React.JSX.Element => (
    <RouterLink
      href={href}
      {...props}
      {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
    />
  );
}

function countOf(count: number | undefined): { count?: number } {
  return count === undefined ? {} : { count };
}

function countProps(
  counts: ReadonlyMap<string, number>,
  id: string,
): { count?: number } {
  return countOf(counts.get(id));
}

function isCurrent(route: Route | undefined, id: string): boolean {
  return route !== undefined && `${route.catalog}/${route.stage}` === id;
}

export type NavigationProps = {
  /** Deployment ids (`catalog/stage`) in the order the API lists them. */
  readonly ids: readonly string[] | undefined;
  readonly counts: ReadonlyMap<string, number>;
  readonly route: Route | undefined;
  /** The view on screen, outside a deployment. */
  readonly view?: View | undefined;
  /** Drifted items across every deployment, once the drift report loads. */
  readonly driftCount?: number | undefined;
  /** Actionable exceptions (product review or overdue) across every deployment, once loaded. */
  readonly reviewCount?: number | undefined;
  /** Retired flags across every deployment, once the archive loads. */
  readonly archivedCount?: number | undefined;
  readonly status?: string | undefined;
  readonly failure?: string | undefined;
};

/** The views, then the deployments, as the sidebar and the drawer list them. */
function NavigationGroups({
  ids,
  counts,
  route,
  view,
  driftCount,
  reviewCount,
  archivedCount,
  status,
  failure,
  onNavigate,
}: NavigationProps & {
  readonly onNavigate?: (() => void) | undefined;
}): React.JSX.Element {
  const renderLink = renderRouterLink(onNavigate);
  const entries: SidebarEntry[] = ids === undefined ? [] : sidebarEntries(ids);
  const singles = entries.filter((entry) => entry.kind === "single");
  const groups = entries.filter((entry) => entry.kind === "group");
  const viewCounts = new Map<View, number | undefined>([
    ["drift", driftCount],
    ["review", reviewCount],
    ["archive", archivedCount],
  ]);
  return (
    <>
      <SidebarGroup label="Views">
        {VIEWS.map((entry) => (
          <SidebarItem
            key={entry.view}
            href={entry.href}
            label={entry.label}
            icon={entry.icon}
            {...countOf(viewCounts.get(entry.view))}
            current={view === entry.view}
            renderLink={renderLink}
          />
        ))}
      </SidebarGroup>
      {status === undefined ? null : <p className="fl-note">{status}</p>}
      {failure === undefined ? null : (
        <p className="fl-note" role="alert">
          {failure}
        </p>
      )}
      {singles.length === 0 ? null : (
        <SidebarGroup label="Deployments">
          {singles.map((entry) => (
            <SidebarItem
              key={entry.id}
              href={hrefOf(entry.id)}
              label={entry.label}
              icon={deploymentIcon(splitDeploymentId(entry.id).stage)}
              {...countProps(counts, entry.id)}
              current={isCurrent(route, entry.id)}
              renderLink={renderLink}
            />
          ))}
        </SidebarGroup>
      )}
      {groups.map((entry) => (
        <SidebarGroup key={entry.catalog} label={entry.catalog}>
          {entry.stages.map((stage) => (
            <SidebarItem
              key={stage.id}
              href={hrefOf(stage.id)}
              label={stage.label}
              icon={deploymentIcon(splitDeploymentId(stage.id).stage)}
              {...countProps(counts, stage.id)}
              current={isCurrent(route, stage.id)}
              renderLink={renderLink}
            />
          ))}
        </SidebarGroup>
      ))}
    </>
  );
}

export type FlagsShellProps = NavigationProps & {
  readonly theme: ThemeStore;
  readonly children: ReactNode;
};

function makeFlagsNav(
  navigation: NavigationProps,
): (close?: () => void) => React.JSX.Element {
  return (close) => <NavigationGroups {...navigation} onNavigate={close} />;
}

/**
 * The app frame: the workspace switcher and search, the views and the
 * deployments in the sidebar, the same navigation in the phone drawer, and
 * the theme row. The navigation is declared once.
 */
export function FlagsShell({
  theme,
  children,
  ...navigation
}: FlagsShellProps): React.JSX.Element {
  const railStatus = useHubRailStatus();
  return (
    <ConsoleShell
      app={CURRENT_APP}
      currentAppId="flags"
      apps={APPS}
      surfaces={PLATFORM_SURFACES}
      {...(railStatus === undefined ? {} : { railStatus })}
      theme={theme}
      navLabel={NAV_LABEL}
      palette={{ store: paletteStore, label: PALETTE_LABEL }}
      nav={makeFlagsNav(navigation)}
    >
      {children}
    </ConsoleShell>
  );
}
