import type { ReactNode } from "react";
import {
  ActivityIcon,
  BarChart3Icon,
  CompassIcon,
  DatabaseIcon,
  FlameIcon,
  Gamepad2Icon,
  GlobeIcon,
  HouseIcon,
  MegaphoneIcon,
  RadioIcon,
  SparklesIcon,
  TrendingUpIcon,
  type LucideIcon,
} from "lucide-react";
import {
  ConsoleShell,
  SidebarGroup,
  SidebarItem,
  type SidebarLinkProps,
} from "@shepherdjerred/console-ui";
import { consoleRouterLink } from "@shepherdjerred/console-client";
import { CONSOLE_LINKS } from "@shepherdjerred/ops-model/tool-links.ts";
import type { DashboardId } from "#shared/contract.ts";
import { BUILTIN_DASHBOARDS } from "#shared/dashboards.ts";
import { useThemeStore } from "#client/theme-context.tsx";

const CURRENT_APP = { label: "Analytics", mark: "A" } as const;

const APPS = CONSOLE_LINKS.map(({ label, url, group }) => ({
  label,
  url,
  group,
}));

const DASHBOARD_ICONS: Readonly<Record<DashboardId, LucideIcon>> = {
  "website-metrics": GlobeIcon,
  "paid-acquisition": MegaphoneIcon,
  "scout-growth": TrendingUpIcon,
  "scout-features": SparklesIcon,
  "storm-product": Gamepad2Icon,
  "streambot-usage": RadioIcon,
};

function navLink(
  close: (() => void) | undefined,
  exact = false,
): (props: SidebarLinkProps) => React.JSX.Element {
  const render = consoleRouterLink({ exact });
  return close === undefined
    ? render
    : (props) => render({ ...props, onClick: close });
}

function AnalyticsNav({
  close,
}: {
  readonly close: (() => void) | undefined;
}): React.JSX.Element {
  const exactLink = navLink(close, true);
  const sectionLink = navLink(close, false);

  return (
    <>
      <SidebarGroup label="Overview">
        <SidebarItem
          href="/"
          label="Overview"
          icon={HouseIcon}
          renderLink={exactLink}
        />
        <SidebarItem
          href="/events"
          label="Live Events"
          icon={ActivityIcon}
          renderLink={sectionLink}
        />
      </SidebarGroup>
      <SidebarGroup label="Dashboards">
        {BUILTIN_DASHBOARDS.map((dash) => (
          <SidebarItem
            key={dash.id}
            href={`/dashboards/${dash.id}`}
            label={dash.name}
            icon={DASHBOARD_ICONS[dash.id]}
            renderLink={sectionLink}
          />
        ))}
      </SidebarGroup>
      <SidebarGroup label="Analysis">
        <SidebarItem
          href="/explore"
          label="Explore"
          icon={CompassIcon}
          renderLink={sectionLink}
        />
        <SidebarItem
          href="/friction"
          label="UX Friction"
          icon={FlameIcon}
          renderLink={sectionLink}
        />
        <SidebarItem
          href="/sql"
          label="SQL Explorer"
          icon={DatabaseIcon}
          renderLink={sectionLink}
        />
      </SidebarGroup>
    </>
  );
}

function renderAnalyticsNav(close?: () => void): React.JSX.Element {
  return <AnalyticsNav close={close} />;
}

/** Shared application shell with app switcher, sidebar navigation, and theme toggle. */
export function AnalyticsShell({
  children,
}: {
  readonly children: ReactNode;
}): React.JSX.Element {
  const theme = useThemeStore();
  return (
    <ConsoleShell
      app={CURRENT_APP}
      apps={APPS}
      theme={theme}
      navLabel="Analytics"
      nav={renderAnalyticsNav}
      sidebarActions={
        <span className="ui-sr-only">
          <BarChart3Icon aria-hidden="true" />
        </span>
      }
    >
      {children}
    </ConsoleShell>
  );
}
