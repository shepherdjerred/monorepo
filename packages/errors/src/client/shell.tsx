import {
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  type AppSwitcherEntry,
  type RenderLinkProps,
  type ThemeStore,
} from "@shepherdjerred/console-ui";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ActivityIcon,
  AlertCircleIcon,
  FolderIcon,
  FolderKeyIcon,
  RotateCcwIcon,
  TagIcon,
} from "lucide-react";
import { Link, useLocation } from "react-router";
import type { ProjectSummary } from "#shared/contract.ts";
import { PALETTE_LABEL, paletteStore } from "./palette.tsx";

const CURRENT_APP = { label: "Errors", mark: "E" } as const;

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

function navLink(onNavigate: (() => void) | undefined) {
  return ({
    href,
    className,
    "aria-current": ariaCurrent,
    children,
  }: RenderLinkProps): React.JSX.Element => (
    <Link
      to={href}
      className={className}
      aria-current={ariaCurrent}
      {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
    >
      {children}
    </Link>
  );
}

/** Draws console-ui links (the back link) with the router's `Link`. */
export const routerLink = navLink(undefined);

function NavGroups({
  projects,
  totalUnresolved,
  totalRegressed,
  onNavigate,
}: ShellNavProps & {
  readonly onNavigate?: (() => void) | undefined;
}): React.JSX.Element {
  const location = useLocation();
  const tab = new URLSearchParams(location.search).get("tab");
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
  return (
    <ConsoleShell
      app={CURRENT_APP}
      apps={SWITCHER_APPS}
      theme={theme}
      navLabel="Primary"
      palette={{ store: paletteStore, label: PALETTE_LABEL }}
      nav={makeErrorsNav(nav)}
    >
      {children}
    </ConsoleShell>
  );
}
