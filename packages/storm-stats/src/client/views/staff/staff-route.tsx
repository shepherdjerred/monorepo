import { staticPageTitle } from "@shepherdjerred/storm-stats/shared/routes.ts";
import {
  setPageDocumentTitle,
  type AppRoute,
} from "@shepherdjerred/storm-stats/client/router.ts";
import { StaffBouncesView } from "@shepherdjerred/storm-stats/client/views/staff-bounces-view.tsx";
import { StaffNetworkView } from "@shepherdjerred/storm-stats/client/views/staff-network-view.tsx";
import { StaffQueryView } from "@shepherdjerred/storm-stats/client/views/staff-query-view.tsx";
import { NoticePage } from "@shepherdjerred/storm-stats/client/notice-page.tsx";

export function StaffRoute({
  route,
}: {
  readonly route: Extract<
    AppRoute,
    { kind: "staff-network" | "staff-bounces" | "staff-query" }
  >;
}) {
  switch (route.kind) {
    case "staff-network":
      return <StaffNetworkView />;
    case "staff-bounces":
      return <StaffBouncesView />;
    case "staff-query":
      return <StaffQueryView filters={route.filters} />;
  }
}

function titleRestrictedPage(heading: HTMLHeadingElement | null): void {
  if (heading !== null) setPageDocumentTitle(staticPageTitle("not-found"));
}

export function StaffRestrictedNotice() {
  return (
    <NoticePage
      headingRef={titleRestrictedPage}
      title="Staff Tailnet View Restricted"
      linkLabel="Return to Public Overview"
    >
      This page is available exclusively on the Tailscale staff listener.
    </NoticePage>
  );
}
