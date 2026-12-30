import { createThemeStore } from "@shepherdjerred/console-ui";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createFlagsAppRouter } from "./client/app.tsx";
import { flagsRouter } from "./trpc-router.ts";

const FIX =
  "Update the flags entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Flags route and procedure", () => {
  const entry = CONSOLES.find(({ id }) => id === "flags");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(
      createFlagsAppRouter(createThemeStore()).routesByPath,
    ).toSorted(),
  );
  expect([...(entry?.procedures ?? [])].toSorted(), FIX).toEqual(
    Object.keys(flagsRouter._def.procedures).toSorted(),
  );
});
