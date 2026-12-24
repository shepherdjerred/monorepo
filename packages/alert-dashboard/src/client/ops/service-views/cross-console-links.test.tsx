import { SERVICE_CATALOG } from "@shepherdjerred/ops-model/catalog.ts";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, test } from "vitest";

import { TrackerIssueSchema } from "#modules/tracker/contract.ts";
import { trackerIssueHref } from "#modules/tracker/quick-create-dialog.tsx";
import type { ServiceDetail } from "#shared/ops-schema";
import { declaredRouteFor } from "#test-fixtures/console-routes";
import { DeliveryReadinessPanel } from "./delivery-readiness-panel.tsx";
import { ServiceReleasesTab } from "./service-tabs.tsx";

function trackerDetail(): ServiceDetail {
  const service = SERVICE_CATALOG.services.find(({ id }) => id === "tracker");
  if (service === undefined) throw new Error("Tracker is not in the catalog");
  return {
    service,
    snapshotGeneratedAt: null,
    signals: [],
    changes: [],
    links: [],
  };
}

/** The one link into Delivery that `node` renders. */
function deliveryLink(node: React.JSX.Element): URL {
  const html = renderToStaticMarkup(
    <QueryClientProvider client={new QueryClient()}>
      {node}
    </QueryClientProvider>,
  );
  const hrefs = [...html.matchAll(/href="(?<href>[^"]+)"/gu)]
    .map((match) => (match.groups?.["href"] ?? "").replaceAll("&amp;", "&"))
    .filter((href) => href.startsWith(APP_HOSTS.delivery));
  expect(hrefs).toHaveLength(1);
  return new URL(hrefs[0] ?? "");
}

describe("links from Hub into other consoles", () => {
  test("a Tracker issue link opens Tracker's issue route", async () => {
    const href = trackerIssueHref(
      TrackerIssueSchema.parse({
        identifier: "SJ-7",
        title: "Fix links",
        team: { key: "SJ" },
      }),
    );
    expect(new URL(href).pathname).toBe("/issues/SJ-7");
    expect(await declaredRouteFor("tracker", href)).toBe("/issues/$");
  });

  test("a Tracker issue link from an incident returns to that incident", async () => {
    const href = trackerIssueHref(
      { identifier: "AI-1698" },
      "/incidents/INC-4",
    );
    expect(await declaredRouteFor("tracker", href)).toBe("/issues/$");
    expect(new URL(href).searchParams.get("returnTo")).toBe("/incidents/INC-4");
  });

  test("the readiness panel opens Delivery's service route", async () => {
    const link = deliveryLink(
      <DeliveryReadinessPanel detail={trackerDetail()} />,
    );
    expect(link.pathname).toBe("/pipelines/tracker");
    expect(await declaredRouteFor("delivery", link.href)).toBe("/pipelines/$");
  });

  test("the releases tab opens Delivery's service route and returns to Hub's", async () => {
    const link = deliveryLink(<ServiceReleasesTab detail={trackerDetail()} />);
    expect(link.pathname).toBe("/pipelines/tracker");
    expect(link.searchParams.get("returnTo")).toBe("/services/tracker");
    expect(await declaredRouteFor("delivery", link.href)).toBe("/pipelines/$");
  });
});
