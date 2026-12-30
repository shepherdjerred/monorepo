import { createThemeStore } from "@shepherdjerred/console-ui";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createChartsRouter } from "./router.tsx";

const FIX =
  "Update the charts entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Charts route", () => {
  const entry = CONSOLES.find(({ id }) => id === "charts");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createChartsRouter(createThemeStore()).routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])], FIX).toEqual([]);
});
