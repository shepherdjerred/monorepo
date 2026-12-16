import {
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  type AppSwitcherEntry,
  type RenderLinkProps,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ActivityIcon,
  AlertCircleIcon,
  FolderIcon,
  FolderKeyIcon,
  RotateCcwIcon,
  TagIcon,
} from "lucide-react";
import { useLocation } from "@tanstack/react-router";
import { z } from "zod";
import type { ProjectSummary } from "#shared/contract.ts";
import {
  routerHrefLink,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import { PALETTE_LABEL, paletteStore } from "./palette.tsx";

const CURRENT_APP = { label: "Errors", mark: "E" } as const;

/** The inbox tab, read loosely: only `regressed` changes the current item. */
const TabSearchSchema = z.object({ tab: z.string().optional() });

const SWITCHER_APPS: readonly AppSwitcherEntry[] = CONSOLE_LINKS.map(
  (link) => ({
    label: link.label,
    url: link.url,
    group: link.group,
  }),
);

export type ShellNavProps = {
  readonly projects: readonly ProjectSummary[];
  readonly totalUnresolved?: number | undefined;
  readonly totalRegressed?: number | undefined;
};

/** console-ui's renderLink, closing the phone drawer when it navigates. */
function navLink(onNavigate: (() => void) | undefined) {
  return (props: RenderLinkProps): React.JSX.Element =>
    routerHrefLink({
      ...props,
      ...(onNavigate === undefined ? {} : { onClick: onNavigate }),
    });
}

function NavGroups({
  projects,
  totalUnresolved,
  totalRegressed,
  onNavigate,
}: ShellNavProps & {
  readonly onNavigate?: (() => void) | undefined;
}): React.JSX.Element {
  const location = useLocation();
  const tab = TabSearchSchema.safeParse(location.search).data?.tab ?? null;
  const renderLink = navLink(onNavigate);

  const isRegressed = location.pathname === "/issues" && tab === "regressed";
  const isUnresolved =
    (location.pathname === "/issues" && tab !== "regressed") ||
    location.pathname.startsWith("/issues/");

  return (
    <>
      <SidebarGroup label="Triage">
        <SidebarItem
          href="/"
          label="Overview"
          icon={ActivityIcon}
          current={location.pathname === "/"}
          renderLink={renderLink}
        />
        <SidebarItem
          href="/issues"
          label="Unresolved"
          icon={AlertCircleIcon}
          {...(totalUnresolved === undefined ? {} : { count: totalUnresolved })}
          current={isUnresolved}
          renderLink={renderLink}
        />
        <SidebarItem
          href="/issues?tab=regressed"
          label="Regressed"
          icon={RotateCcwIcon}
          {...(totalRegressed !== undefined && totalRegressed > 0
            ? { count: totalRegressed }
            : {})}
          current={isRegressed}
          renderLink={renderLink}
        />
        <SidebarItem
          href="/releases"
          label="Releases"
          icon={TagIcon}
          current={location.pathname.startsWith("/releases")}
          renderLink={renderLink}
        />
        <SidebarItem
          href="/projects"
          label="Projects & DSNs"
          icon={FolderKeyIcon}
          current={location.pathname === "/projects"}
          renderLink={renderLink}
        />
      </SidebarGroup>
      <SidebarGroup label="Projects">
        {projects.map((project) => {
          const href = `/projects/${encodeURIComponent(project.slug)}`;
          return (
            <SidebarItem
              key={project.id}
              href={href}
              label={project.name}
              icon={FolderIcon}
              count={project.unresolvedCount}
              current={location.pathname === href}
              renderLink={renderLink}
            />
          );
        })}
      </SidebarGroup>
    </>
  );
}

function makeErrorsNav(
  nav: ShellNavProps,
): (close?: () => void) => React.JSX.Element {
  return (close) => <NavGroups {...nav} onNavigate={close} />;
}

/** The frame around every page: sidebar, phone bar and drawer, palette button. */
export function ErrorsShell({
  theme,
  children,
  ...nav
}: ShellNavProps & {
  readonly theme: ThemeStore;
  readonly children: React.ReactNode;
}): React.JSX.Element {
  const railStatus = useHubRailStatus();
  return (
    <ConsoleShell
      app={CURRENT_APP}
      currentAppId="errors"
      apps={SWITCHER_APPS}
      surfaces={PLATFORM_SURFACES}
      {...(railStatus === undefined ? {} : { railStatus })}
      theme={theme}
      navLabel="Primary"
      palette={{ store: paletteStore, label: PALETTE_LABEL }}
      nav={makeErrorsNav(nav)}
    >
      {children}
    </ConsoleShell>
  );
}
