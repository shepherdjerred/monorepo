import { createThemeStore } from "@shepherdjerred/console-ui";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createCacheRouter } from "./router.tsx";

const FIX =
  "Update the ci-cache entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every CI Cache route", () => {
  const entry = CONSOLES.find(({ id }) => id === "ci-cache");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createCacheRouter(createThemeStore()).routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])], FIX).toEqual([]);
});
