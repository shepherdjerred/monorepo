import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { appRouter } from "@shepherdjerred/test-engine/router.ts";
import { expect, test } from "vitest";
import { createAppRouter } from "./routes.tsx";

const FIX =
  "Update the test-engine entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Test Engine route and procedure", () => {
  const entry = CONSOLES.find(({ id }) => id === "test-engine");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createAppRouter().routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])].toSorted(), FIX).toEqual(
    Object.keys(appRouter._def.procedures).toSorted(),
  );
});
