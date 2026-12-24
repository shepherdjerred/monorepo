import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";
import type { ChangeFeed } from "#client/change-feed.ts";
import { createDeliveryRouter } from "#client/router.tsx";
import { matchDeliverySearch } from "#infrastructure/hub/search.ts";

const feed: ChangeFeed = {
  start: () => null,
  getSnapshot: () => "live",
  subscribe: () => () => null,
};

/** Hub opens these paths on Delivery's origin, so each must be a real page. */
test("every search result links to a page Delivery serves", () => {
  const router = createDeliveryRouter(new QueryClient(), feed);
  const { items } = matchDeliverySearch(
    {
      approvals: [
        { id: "dep-1", serviceId: "tracker", environmentId: "tracker/prod" },
      ],
      services: new Map([["tracker", { title: "Tracker" }]]),
      deployments: [
        {
          id: "dep-2",
          serviceId: "tracker",
          environmentId: "tracker/prod",
          status: "succeeded",
          kind: "deploy",
        },
      ],
      commits: [
        {
          sha: "abcdef1234567890",
          title: "fix(tracker): links",
          author: "jerred",
          verdict: "passed",
        },
      ],
    },
    "tracker",
    10,
  );

  expect(
    items.map((item) => [
      item.kind,
      router.getMatchedRoutes(item.path)[2]?.fullPath,
    ]),
  ).toEqual([
    ["approval", "/deployments/$deploymentId"],
    ["service", "/pipelines/$serviceId/"],
    ["deployment", "/deployments/$deploymentId"],
    ["commit", "/commits/$sha"],
  ]);
});
