import { useEffect } from "react";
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

export function StaffRestrictedNotice() {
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
