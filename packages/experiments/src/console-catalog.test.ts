import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createStandaloneExperimentsRouter } from "./browser/standalone-shell.tsx";
import { experimentsRouter } from "./trpc-router.ts";

const FIX =
  "Update the experiments entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Experiments route and procedure", () => {
  const entry = CONSOLES.find(({ id }) => id === "experiments");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createStandaloneExperimentsRouter().routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])].toSorted(), FIX).toEqual(
    Object.keys(experimentsRouter._def.procedures).toSorted(),
  );
});
