import { expect, test } from "vitest";
import {
  managedFlagInventory,
  materializeManagedNamespaceEnvironment,
} from "./managed-flag-inventory.ts";
import { retiredFlagDeclarations } from "./retired-flag-declarations.ts";

test("tracker-writes-enabled is retired from inventory and declared retired in tracker/prod", () => {
  const prod = materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    "prod",
    "tracker",
  );
  expect(prod.some((flag) => flag.key === "tracker-writes-enabled")).toBe(
    false,
  );
  expect(
    managedFlagInventory.flags.some(
      (flag) => flag.key === "tracker-writes-enabled",
    ),
  ).toBe(false);
  expect(retiredFlagDeclarations).toContainEqual({
    environment: "prod",
    namespace: "tracker",
    key: "tracker-writes-enabled",
  });
});
