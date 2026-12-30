import { createThemeStore } from "@shepherdjerred/console-ui";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createGolinkRouter } from "./router.tsx";

const FIX =
  "Update the golink entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Go link route", () => {
  const entry = CONSOLES.find(({ id }) => id === "golink");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createGolinkRouter(createThemeStore()).routesByPath).toSorted(),
  );
});
