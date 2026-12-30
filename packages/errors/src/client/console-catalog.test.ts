import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createErrorsRouter } from "./router.tsx";
import { themeStore } from "./theme.ts";

const FIX =
  "Update the errors entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Errors route", () => {
  const entry = CONSOLES.find(({ id }) => id === "errors");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createErrorsRouter(themeStore).routesByPath).toSorted(),
  );
});
