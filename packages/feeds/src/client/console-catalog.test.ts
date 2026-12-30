import { createThemeStore } from "@shepherdjerred/console-ui";
import { feedsRouter } from "@shepherdjerred/feeds/server/trpc-router.ts";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createFeedsRouter } from "./router.tsx";

const FIX =
  "Update the feeds entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Feeds route and procedure", () => {
  const entry = CONSOLES.find(({ id }) => id === "feeds");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createFeedsRouter(createThemeStore()).routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])].toSorted(), FIX).toEqual(
    Object.keys(feedsRouter._def.procedures).toSorted(),
  );
});
