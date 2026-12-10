import { ShieldAlert } from "lucide-react";
import {
  ServerOverviewResponseSchema,
  ViewerInfoSchema,
  type ServerOverviewResponse,
  type ViewerRole,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { staticPageTitle } from "@shepherdjerred/storm-stats/shared/routes.ts";
import { useApiQuery, ViewerRoleContext } from "./api.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { Loaded } from "@shepherdjerred/loaded";
import { useEffect, useRef, useState, type ReactNode } from "react";
import { formatInt } from "./format.ts";
import { LiveAnnouncerProvider } from "./live-announcer.tsx";
import {
  buildRouteHref,
  navigate,
  playerProfilePath,
  setPageDocumentTitle,
  useRoute,
  type AppRoute,
} from "./router.ts";
import { renderQueryGate } from "./components/brand.tsx";
import { Breadcrumbs } from "./components/breadcrumbs.tsx";
import { SpaLink } from "./components/spa-link.tsx";
import {
  buildBreadcrumbTrail,
  PUBLIC_SECTIONS,
  STAFF_SECTIONS,
  type SectionLink,
} from "./sections.ts";
import { ActivityView } from "./views/activity-view.tsx";
import { EconomyView } from "./views/domains/economy-view.tsx";
import { MinigamesView } from "./views/domains/minigames-view.tsx";
import { ProgressionView } from "./views/domains/progression-view.tsx";
import { ServerHealthView } from "./views/domains/server-health-view.tsx";
import { OverviewView } from "./views/overview-view.tsx";
import { PlayerProfileView } from "./views/player-profile-view.tsx";
import { PlayersView } from "./views/players-view.tsx";
import { PvpView } from "./views/pvp-view.tsx";
import { StaffBouncesView } from "./views/staff-bounces-view.tsx";
import { StaffNetworkView } from "./views/staff-network-view.tsx";
import { StaffQueryView } from "./views/staff-query-view.tsx";
import {
  PageHeader,
  PageHeaderSlotContext,
} from "./components/page-header.tsx";

export type AppProps = {
  /** Places the section navigation in the static header's sub-nav bar. */
  readonly placeSectionNav: (nav: ReactNode) => ReactNode;
  /** Places the breadcrumb trail above the main panel. */
  readonly placeBreadcrumbs: (trail: ReactNode) => ReactNode;
  /** Places the section links under the drawer's Stats row. */
  readonly placeDrawerSections: (links: ReactNode) => ReactNode;
  /**
   * Hosts each page's title panel above the page panel; null (static
   * rendering) leaves the title in place at the top of the page.
   */
  readonly pageHeaderSlot: HTMLElement | null;
  /** Closes the compact navigation drawer after an in-app navigation. */
  readonly closeDrawer: () => void;
};

export function App(props: AppProps) {
  const [queryClient] = useState(() => new QueryClient());
  return (
    <QueryClientProvider client={queryClient}>
      <LiveAnnouncerProvider>
        <StormShell {...props} />
      </LiveAnnouncerProvider>
    </QueryClientProvider>
  );
}

function StormShell({
  placeSectionNav,
  placeBreadcrumbs,
  placeDrawerSections,
  pageHeaderSlot,
  closeDrawer,
}: AppProps) {
  const route = useRoute();
  const viewerQuery = useApiQuery("/api/v1/viewer", ViewerInfoSchema, "viewer");

  const viewer =
    viewerQuery.state.status === "done" ? viewerQuery.state.data : undefined;
  const publicBlocked = viewer?.role === "public" && !viewer.publicEnabled;

  const overviewQuick = useApiQuery(
    viewer === undefined || publicBlocked ? null : "/api/v1/overview",
    ServerOverviewResponseSchema,
    "public",
    { viewerRole: viewer?.role },
  );
  const trail = buildBreadcrumbTrail(route);

  return (
    <PageHeaderSlotContext value={pageHeaderSlot}>
      {trail === null ? null : placeBreadcrumbs(<Breadcrumbs trail={trail} />)}
      {placeDrawerSections(
        <DrawerSections
          route={route}
          isStaff={viewer?.role === "staff"}
          onNavigate={closeDrawer}
        />,
      )}
      {placeSectionNav(
        <SectionNav
          route={route}
          isStaff={viewer?.role === "staff"}
          liveOverview={Loaded.getOrElse(overviewQuick.state, undefined)}
        />,
      )}
      {viewer === undefined ? (
        <h1 id="page-heading" tabIndex={-1} className="visually-hidden">
          The Storm Stats
        </h1>
      ) : null}
      {renderQueryGate(viewerQuery, "Checking access…", (authorizedViewer) =>
        authorizedViewer.role === "public" &&
        !authorizedViewer.publicEnabled ? (
          <PublicPausedNotice />
        ) : (
          <ViewerRoleContext value={authorizedViewer.role}>
            <ActiveRouteView route={route} viewerRole={authorizedViewer.role} />
          </ViewerRoleContext>
        ),
      )}
    </PageHeaderSlotContext>
  );
}

function SectionLinks({
  links,
  route,
}: {
  readonly links: readonly SectionLink[];
  readonly route: AppRoute;
}) {
  return (
    <ul className="section-nav-links">
      {links.map((link) => (
        <li key={link.href}>
          <SpaLink
            href={link.href}
            ariaCurrent={link.current(route) ? "page" : undefined}
          >
            {link.label}
          </SpaLink>
        </li>
      ))}
    </ul>
  );
}

/**
 * The same section links for the compact drawer, as the forum lists a tab's
 * section links under it in its off-canvas menu (the sub-nav bar is hidden
 * on phones).
 */
function DrawerSections({
  route,
  isStaff,
  onNavigate,
}: {
  readonly route: AppRoute;
  readonly isStaff: boolean;
  readonly onNavigate: () => void;
}) {
  const links = isStaff
    ? [...PUBLIC_SECTIONS, ...STAFF_SECTIONS]
    : PUBLIC_SECTIONS;
  return links.map((link) => (
    <SpaLink
      key={link.href}
      href={link.href}
      ariaCurrent={link.current(route) ? "page" : undefined}
      onNavigate={onNavigate}
    >
      {link.label}
    </SpaLink>
  ));
}

/** XenForo-style child links of the Stats tab, plus the live player count. */
function SectionNav({
  route,
  isStaff,
  liveOverview,
}: {
  readonly route: AppRoute;
  readonly isStaff: boolean;
  readonly liveOverview: ServerOverviewResponse | undefined;
}) {
  const isOnline = liveOverview !== undefined && liveOverview.onlineNow > 0;
  const navRef = useRef<HTMLElement>(null);
  const currentHref = [...PUBLIC_SECTIONS, ...STAFF_SECTIONS].find((link) =>
    link.current(route),
  )?.href;

  // Phones scroll the sub-nav sideways; keep the current section in view. The
  // scroller is moved directly so the window itself never scrolls, and again
  // when it resizes (the live player count beside it loads later).
  useEffect(() => {
    const scroller = navRef.current;
    if (scroller === null) {
      return;
    }
    const revealCurrent = (): void => {
      const link = scroller.querySelector<HTMLElement>('[aria-current="page"]');
      if (link === null) {
        return;
      }
      const linkRect = link.getBoundingClientRect();
      const linkStart =
        linkRect.left -
        scroller.getBoundingClientRect().left +
        scroller.scrollLeft;
      const linkEnd = linkStart + linkRect.width;
      if (linkStart < scroller.scrollLeft) {
        scroller.scrollLeft = linkStart;
      } else if (linkEnd > scroller.scrollLeft + scroller.clientWidth) {
        scroller.scrollLeft = linkEnd - scroller.clientWidth;
      }
    };
    revealCurrent();
    const observer = new ResizeObserver(revealCurrent);
    observer.observe(scroller);
    return () => {
      observer.disconnect();
    };
  }, [currentHref, isStaff]);

  return (
    <div className="section-nav stormSiteInner">
      <nav
        ref={navRef}
        aria-label="Stats sections"
        className="section-nav-scroll"
      >
        <SectionLinks links={PUBLIC_SECTIONS} route={route} />
        {isStaff ? (
          <div className="section-nav-staff">
            <span className="staff-badge">
              <ShieldAlert size={12} aria-hidden="true" />
              Staff
            </span>
            <SectionLinks links={STAFF_SECTIONS} route={route} />
          </div>
        ) : null}
      </nav>
      <p className="section-nav-status">
        <span
          className={isOnline ? "status-dot" : "status-dot status-dot-offline"}
          aria-hidden="true"
        />
        <span className="section-nav-status-label">Online: </span>
        {liveOverview === undefined
          ? "—"
          : `${formatInt(liveOverview.onlineNow)} / ${formatInt(liveOverview.maxPlayers)}`}
      </p>
    </div>
  );
}

function PublicPausedNotice() {
  return (
    <div className="stack-lg">
      <PageHeader>
        <h1 id="page-heading" tabIndex={-1}>
          Public Stats Paused
        </h1>
      </PageHeader>
      <p className="block-message">
        Public player statistics are currently disabled via feature flag. Staff
        members can still access full analytics over the Tailnet listener.
      </p>
    </div>
  );
}

function ActiveRouteView({
  route,
  viewerRole,
}: {
  readonly route: AppRoute;
  readonly viewerRole: ViewerRole;
}) {
  switch (route.kind) {
    case "overview":
      return <OverviewView />;
    case "activity":
      return <ActivityView />;
    case "players":
      return <PlayersView queryParams={route.query} viewerRole={viewerRole} />;
    case "player":
      return (
        <PlayerProfileView
          playerId={route.id}
          tab={route.tab}
          viewerRole={viewerRole}
          onTabChange={(nextTab) => {
            navigate(playerProfilePath(route.id, nextTab), {
              replace: true,
              preserveScroll: true,
            });
          }}
        />
      );
    case "pvp":
      return <PvpView />;
    case "progression":
      return (
        <ProgressionView
          tab={route.tab}
          onTabChange={(nextTab) => {
            navigate(buildRouteHref({ kind: "progression", tab: nextTab }), {
              replace: true,
              preserveScroll: true,
            });
          }}
        />
      );
    case "economy":
      return (
        <EconomyView
          tab={route.tab}
          onTabChange={(nextTab) => {
            navigate(buildRouteHref({ kind: "economy", tab: nextTab }), {
              replace: true,
              preserveScroll: true,
            });
          }}
        />
      );
    case "minigames":
      return (
        <MinigamesView
          tab={route.tab}
          onTabChange={(nextTab) => {
            navigate(buildRouteHref({ kind: "minigames", tab: nextTab }), {
              replace: true,
              preserveScroll: true,
            });
          }}
        />
      );
    case "server":
      return (
        <ServerHealthView
          window={route.window}
          onWindowChange={(nextWindow) => {
            navigate(buildRouteHref({ kind: "server", window: nextWindow }), {
              replace: true,
              preserveScroll: true,
            });
          }}
        />
      );
    case "staff-network":
      return viewerRole === "staff" ? (
        <StaffNetworkView />
      ) : (
        <StaffRestrictedNotice />
      );
    case "staff-bounces":
      return viewerRole === "staff" ? (
        <StaffBouncesView />
      ) : (
        <StaffRestrictedNotice />
      );
    case "staff-query":
      return viewerRole === "staff" ? (
        <StaffQueryView filters={route.filters} />
      ) : (
        <StaffRestrictedNotice />
      );
    case "not-found":
      return (
        <NoticePage
          title="Page Not Found"
          linkLabel="Return to Server Overview"
          primary
        >
          No Stats page exists at <code>{route.pathname}</code>.
        </NoticePage>
      );
  }
}

function StaffRestrictedNotice() {
  // The public listener answers staff paths as 404s; keep the staff page's
  // name out of the tab after a client-side navigation here too.
  useEffect(() => {
    setPageDocumentTitle(staticPageTitle("not-found"));
  }, []);
  return (
    <NoticePage
      title="Staff Tailnet View Restricted"
      linkLabel="Return to Public Overview"
    >
      This page is available exclusively on the Tailscale staff listener.
    </NoticePage>
  );
}

function NoticePage({
  title,
  linkLabel,
  primary = false,
  children,
}: {
  readonly title: string;
  readonly linkLabel: string;
  readonly primary?: boolean;
  readonly children: ReactNode;
}) {
  return (
    <div className="stack-lg">
      <PageHeader>
        <h1 id="page-heading" tabIndex={-1}>
          {title}
        </h1>
      </PageHeader>
      <p className="block-message">{children}</p>
      <p className="form-actions">
        <SpaLink href="/" className={primary ? "btn btn-primary" : "btn"}>
          {linkLabel}
        </SpaLink>
      </p>
    </div>
  );
}
