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
import { useLocation } from "@tanstack/react-router";
import { z } from "zod";
import type { ProjectSummary } from "#shared/contract.ts";
import { AppLink } from "./links.tsx";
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

function navLink(onNavigate: (() => void) | undefined) {
  return ({
    href,
    className,
    "aria-current": ariaCurrent,
    children,
  }: RenderLinkProps): React.JSX.Element => (
    <AppLink
      href={href}
      className={className}
      {...(ariaCurrent === undefined ? {} : { "aria-current": ariaCurrent })}
      {...(onNavigate === undefined ? {} : { onClick: onNavigate })}
    >
      {children}
    </AppLink>
  );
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
      nav={(close) => <NavGroups {...nav} onNavigate={close} />}
    >
      {children}
    </ConsoleShell>
  );
}
