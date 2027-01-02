import { Outlet, useLocation } from "@tanstack/react-router";
import { useState, type ReactNode } from "react";
import { createPortal } from "react-dom";
import { StormLinkProvider } from "@shepherdjerred/storm-theme/react";
import { LoadingBlockDefaults } from "@shepherdjerred/loaded/react.tsx";
import {
  ViewerInfoSchema,
  type ViewerInfo,
} from "@shepherdjerred/storm-stats/shared/contract.ts";
import { matchNextPage } from "@shepherdjerred/storm-stats/shared/next/pages.ts";
import {
  formatDocumentTitle,
  staticPageTitle,
} from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  useApiQuery,
  ViewerRoleContext,
} from "@shepherdjerred/storm-stats/web/api.ts";
import { useForumViewer } from "@shepherdjerred/storm-stats/web/forum.ts";
import { requireElement } from "@shepherdjerred/storm-stats/web/start-page.ts";
import { PageHeader } from "@shepherdjerred/storm-stats/next/ui/page-header.tsx";
import { QueryRegion } from "@shepherdjerred/storm-stats/next/ui/query-region.tsx";
import { SiteLink } from "@shepherdjerred/storm-stats/next/ui/site-link.tsx";
import {
  EmptyState,
  ErrorState,
  LoadingState,
} from "@shepherdjerred/storm-stats/next/ui/states.tsx";
import { SectionBar } from "./section-bar.tsx";
import {
  EVENTS_SECTIONS,
  EVENTS_TAB,
  MODERATION_LINK,
  STAFF_LINKS,
  STATS_SECTIONS,
  sectionOfPage,
} from "./sections.ts";
import { drawerSectionList } from "./static-chrome.ts";

function useStaffLinks(viewer: ViewerInfo | undefined) {
  const forum = useForumViewer();
  return [
    ...(viewer?.role === "staff" ? STAFF_LINKS : []),
    ...(forum.data?.canView === true && !forum.isError
      ? [MODERATION_LINK]
      : []),
  ];
}

export function NotFoundPage() {
  return (
    <>
      <PageHeader title="Page Not Found" />
      <EmptyState
        action={
          <SiteLink className="statsButton" href="/">
            Go to the overview
          </SiteLink>
        }
      >
        There is no Stats page at this address.
      </EmptyState>
    </>
  );
}

/** Replaces the title the address gave the page. */
function titleAsNotFound(node: HTMLSpanElement | null): void {
  if (node !== null)
    document.title = formatDocumentTitle(staticPageTitle("not-found"));
}

/** A staff page on the public listener, which must not be named. */
function HiddenPage() {
  return (
    <>
      <span hidden ref={titleAsNotFound} />
      <NotFoundPage />
    </>
  );
}

function PausedPage() {
  return (
    <>
      <PageHeader title="Stats are paused" />
      <EmptyState>Player stats are switched off for now.</EmptyState>
    </>
  );
}

/** The shared parts around every page. */
function StatsDefaults({ children }: { readonly children: ReactNode }) {
  return (
    <StormLinkProvider link={SiteLink}>
      <LoadingBlockDefaults
        fallback={<LoadingState />}
        renderError={() => (
          <ErrorState
            message="Part of the site didn't load."
            retryLabel="Reload the page"
            onRetry={() => {
              location.reload();
            }}
          />
        )}
      >
        {children}
      </LoadingBlockDefaults>
    </StormLinkProvider>
  );
}

export function Frame() {
  const { pathname, hash } = useLocation({
    select: (location) => ({
      pathname: location.pathname,
      hash: location.hash,
    }),
  });
  const page = matchNextPage(pathname);
  const section = sectionOfPage(page?.id);
  const onEvents = section?.id === EVENTS_TAB.id;
  const viewer = useApiQuery("/api/v1/viewer", ViewerInfoSchema, "viewer");
  const staff = useStaffLinks(
    viewer.state.status === "done" ? viewer.state.data : undefined,
  );
  const [bar] = useState(() => requireElement(".stormSiteSubNav"));
  const [drawer] = useState(drawerSectionList);

  const currentEvent =
    page?.id === "events"
      ? EVENTS_SECTIONS.find(
          ({ href }) => href === `/events${hash === "" ? "" : `#${hash}`}`,
        )
      : undefined;
  return (
    <StatsDefaults>
      {createPortal(
        <SectionBar
          label={onEvents ? "Events" : "Stats"}
          sections={onEvents ? EVENTS_SECTIONS : STATS_SECTIONS}
          staff={staff}
          current={
            onEvents
              ? (currentEvent?.id ?? null)
              : (section?.id ??
                staff.find(({ href }) => href === pathname)?.id ??
                null)
          }
        />,
        bar,
      )}
      {createPortal(
        staff.map(({ id, title, href }) => (
          <a
            key={id}
            href={href}
            data-storm-section={id}
            aria-current={href === pathname ? "page" : undefined}
          >
            {title}
          </a>
        )),
        drawer,
      )}
      <QueryRegion query={viewer} label="Checking access">
        {(info) => (
          <ViewerRoleContext value={info.role}>
            {info.role === "public" && !info.publicEnabled ? (
              <PausedPage />
            ) : page === null ? (
              <NotFoundPage />
            ) : page.staff && info.role !== "staff" ? (
              <HiddenPage />
            ) : (
              <Outlet />
            )}
          </ViewerRoleContext>
        )}
      </QueryRegion>
    </StatsDefaults>
  );
}
