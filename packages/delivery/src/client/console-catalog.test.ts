import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { QueryClient } from "@tanstack/react-query";
import { expect, test } from "vitest";
import { Delivery } from "#infrastructure/delivery.ts";
import { createDatabase } from "#infrastructure/database.ts";
import { createBrowserRouter } from "#server/browser/router.ts";
import { createServerHandlers } from "#server/handlers/server-handlers.ts";
import { createChangeFeed } from "./change-feed.ts";
import { createDeliveryRouter } from "./router.tsx";

const FIX =
  "Update the delivery entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

function noop(): void {
  // Unused test callback.
}

test("the console telemetry catalog lists every Delivery route and procedure", () => {
  const entry = CONSOLES.find(({ id }) => id === "delivery");
  const queryClient = new QueryClient();
  const feed = createChangeFeed(queryClient, () => noop);
  const router = createDeliveryRouter(queryClient, feed);
  const delivery = new Delivery(
    createDatabase("postgres://unused:unused@127.0.0.1:1/unused"),
    1,
  );
  const handlers = createServerHandlers(
    {
      delivery,
      ciOrigin: "https://woodpecker.sjer.red",
      ciRepositoryId: 1,
      qualifyBuild: () => Promise.resolve("verified" as const),
      peerAddress: () => "127.0.0.1",
      config: {
        publicOrigin: "http://delivery.test",
        machineCredentials: [],
        writesEnabled: () => Promise.resolve(true),
        operatorLogins: () => Promise.resolve([]),
        trustedProxyAddresses: () => Promise.resolve([]),
      },
    },
    noop,
  );
  const trpcRouter = createBrowserRouter(handlers);

  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(router.routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])].toSorted(), FIX).toEqual(
    Object.keys(trpcRouter._def.procedures).toSorted(),
  );
});
