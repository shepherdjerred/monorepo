import { adminRouter } from "@shepherdjerred/mail/server/admin-router.ts";
import { CONSOLES } from "@shepherdjerred/ops-model/surfaces/console-telemetry-catalog.ts";
import { expect, test } from "vitest";
import { createMailRouter } from "./router.tsx";
import { themeStore } from "./theme.ts";

const FIX =
  "Update the mail entry in packages/ops-model/src/surfaces/console-telemetry-catalog.ts";

test("the console telemetry catalog lists every Mail route and procedure", () => {
  const entry = CONSOLES.find(({ id }) => id === "mail");
  expect([...(entry?.routes ?? [])].toSorted(), FIX).toEqual(
    Object.keys(createMailRouter(themeStore).routesByPath).toSorted(),
  );
  expect([...(entry?.procedures ?? [])].toSorted(), FIX).toEqual(
    Object.keys(adminRouter._def.procedures).toSorted(),
  );
});
