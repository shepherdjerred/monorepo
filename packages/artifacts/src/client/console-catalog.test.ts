import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { appRouter } from "#server/router.ts";
import { createAppRouter } from "./app.tsx";

const sorted = (values: readonly string[]): string[] => [...values].toSorted();

test("the console telemetry catalog lists every Artifacts route and procedure", () => {
  const entry = CONSOLES.find((console) => console.id === "artifacts");
  const router = createAppRouter();
  const hint =
    "Update the artifacts entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

  expect(entry, hint).toBeDefined();
  expect(sorted(entry?.routes ?? []), hint).toEqual(
    sorted(Object.keys(router.routesByPath)),
  );
  expect(sorted(entry?.procedures ?? []), hint).toEqual(
    sorted(Object.keys(appRouter._def.procedures)),
  );
});
