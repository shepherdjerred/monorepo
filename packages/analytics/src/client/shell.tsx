import { useMemo, type ReactNode } from "react";
import {
  ActivityIcon,
  BarChart3Icon,
  CompassIcon,
  DatabaseIcon,
  FlameIcon,
  Gamepad2Icon,
  GaugeIcon,
  GlobeIcon,
  HouseIcon,
  MegaphoneIcon,
  RadioIcon,
  SparklesIcon,
  TrendingUpIcon,
  type LucideIcon,
} from "lucide-react";
import {
  ConsoleCommandPalette,
  ConsoleShell,
  createCommandPaletteStore,
  SidebarGroup,
  SidebarItem,
  type PaletteSections,
  type SidebarLinkProps,
} from "@shepherdjerred/console-ui";
import {
  consoleRouterLink,
  hubFederatedSearch,
  useConsolePaletteNavigate,
  useHubRailStatus,
} from "@shepherdjerred/console-client";
import {
  CONSOLE_LINKS,
  PLATFORM_SURFACES,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { useThemeStore } from "#client/theme-context.tsx";
import { BUILTIN_DASHBOARDS, type DashboardId } from "#shared/dashboards.ts";

const CURRENT_APP = { label: "Analytics", mark: "A" } as const;
const PALETTE_LABEL = "Search Analytics and platform";
const paletteStore = createCommandPaletteStore();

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
  "console-latency": GaugeIcon,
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

/** Shared application shell with Option A rail, sidebar navigation, ⌘K palette, and theme toggle. */
export function AnalyticsShell({
  children,
}: {
  readonly children: ReactNode;
}): React.JSX.Element {
  const theme = useThemeStore();
  const railStatus = useHubRailStatus();
  const onNavigate = useConsolePaletteNavigate();
  const localSections = useMemo<PaletteSections<undefined>>(
    () => [
      {
        heading: "Analytics",
        items: [
          {
            id: "analytics:overview",
            label: "Overview",
            detail: "/",
            icon: HouseIcon,
            href: "/",
            run: () => {
              onNavigate("/");
            },
          },
          {
            id: "analytics:events",
            label: "Live Events",
            detail: "/events",
            icon: ActivityIcon,
            href: "/events",
            run: () => {
              onNavigate("/events");
            },
          },
          {
            id: "analytics:explore",
            label: "Explore",
            detail: "/explore",
            icon: CompassIcon,
            href: "/explore",
            run: () => {
              onNavigate("/explore");
            },
          },
          {
            id: "analytics:friction",
            label: "UX Friction",
            detail: "/friction",
            icon: FlameIcon,
            href: "/friction",
            run: () => {
              onNavigate("/friction");
            },
          },
          {
            id: "analytics:sql",
            label: "SQL Explorer",
            detail: "/sql",
            icon: DatabaseIcon,
            href: "/sql",
            run: () => {
              onNavigate("/sql");
            },
          },
        ],
      },
      {
        heading: "Dashboards",
        items: BUILTIN_DASHBOARDS.map((dash) => {
          const href = `/dashboards/${dash.id}`;
          return {
            id: `analytics:dash:${dash.id}`,
            label: dash.name,
            detail: href,
            icon: DASHBOARD_ICONS[dash.id],
            href,
            run: () => {
              onNavigate(href);
            },
          };
        }),
      },
    ],
    [onNavigate],
  );
  return (
    <>
      <ConsoleCommandPalette
        store={paletteStore}
        currentAppId="analytics"
        surfaces={PLATFORM_SURFACES}
        theme={theme}
        localSections={localSections}
        fetchSearch={hubFederatedSearch}
        onNavigate={onNavigate}
        label={PALETTE_LABEL}
      />
      <ConsoleShell
        app={CURRENT_APP}
        currentAppId="analytics"
        apps={APPS}
        surfaces={PLATFORM_SURFACES}
        {...(railStatus === undefined ? {} : { railStatus })}
        theme={theme}
        navLabel="Analytics"
        palette={{ store: paletteStore, label: PALETTE_LABEL }}
        nav={renderAnalyticsNav}
        sidebarActions={
          <span className="ui-sr-only">
            <BarChart3Icon aria-hidden="true" />
          </span>
        }
      >
        {children}
      </ConsoleShell>
    </>
  );
}
