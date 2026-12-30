import inventory from "@shepherdjerred/feature-flags/managed-flag-inventory.json" with { type: "json" };
import { flagDeployments, type FlagDeployment } from "./deployments.ts";
import { validateManagedFlagInventory } from "./inventory-validators.ts";
import { classifyManagedBoolean } from "./rollout-state.ts";
import type { ManagedBooleanFlagKey } from "./managed-flag-keys.generated.ts";
import {
  ManagedFlagInventoryBaseSchema,
  type ManagedFlag,
  type ManagedFlagInventory,
} from "./managed-flag-schema.ts";

export type ManagedFlagType = "boolean" | "variant";

export const ManagedFlagInventorySchema =
  ManagedFlagInventoryBaseSchema.superRefine(validateManagedFlagInventory);

export function materializeManagedNamespaceEnvironment(
  inventoryValue: ManagedFlagInventory,
  environmentKey: string,
  namespaceKey: string,
): ManagedFlag[] {
  const environment = inventoryValue.environments.find(
    (candidate) => candidate.key === environmentKey,
  );
  if (environment === undefined)
    throw new Error(`unknown managed environment: ${environmentKey}`);
  if (
    !inventoryValue.namespaces.some(
      (namespace) => namespace.key === namespaceKey,
    )
  )
    throw new Error(`unknown managed namespace: ${namespaceKey}`);

  const overridesByKey = new Map(
    environment.overrides.map((override) => [override.key, override]),
  );
  return inventoryValue.flags
    .map((flag) => {
      const override = overridesByKey.get(flag.key);
      if (override === undefined) return flag;
      if (flag.type === "boolean" && override.type === "boolean")
        return { ...flag, ...override };
      if (flag.type === "variant" && override.type === "variant")
        return { ...flag, ...override };
      throw new Error(`override type mismatch for ${flag.key}`);
    })
    .filter((flag) => flag.namespace === namespaceKey);
}

export const managedFlagInventory = ManagedFlagInventorySchema.parse(inventory);

/** Policy is checked in CI; parsing fixtures and observing expired reviews stays deterministic. */
export function defaultOnPolicyViolations(
  value: ManagedFlagInventory,
  deployments: readonly FlagDeployment[] = flagDeployments,
): string[] {
  return deployments.flatMap((deployment) =>
    materializeManagedNamespaceEnvironment(
      value,
      deployment.stage,
      deployment.catalog,
    ).flatMap((flag) => {
      if (flag.type !== "boolean" || classifyManagedBoolean(flag) === "on")
        return [];
      return flag.defaultOffExceptions?.some(
        (e) => e.environment === deployment.stage,
      ) === true
        ? []
        : [
            `${deployment.stage}/${deployment.catalog}/${flag.key}: default-off behavior needs a tracked exception`,
          ];
    }),
  );
}

/** Keep typed consumer outage defaults aligned with the effective declaration. */
export function managedBooleanDefault(
  key: ManagedBooleanFlagKey,
  environment = "prod",
): boolean {
  const flag = managedFlagInventory.flags.find((f) => f.key === key);
  if (flag?.type !== "boolean")
    throw new Error(`unknown managed boolean flag: ${key}`);
  const resolved = materializeManagedNamespaceEnvironment(
    managedFlagInventory,
    environment,
    flag.namespace,
  ).find((f) => f.key === key);
  if (resolved?.type !== "boolean")
    throw new Error(`managed boolean flag missing: ${environment}/${key}`);
  return resolved.default;
}

export const managedFlagNamespaces = managedFlagInventory.namespaces.map(
  (namespace) => namespace.key,
);

function collectRuntimeManagedVariantKeys(
  inventoryValue: ManagedFlagInventory,
): ReadonlySet<string> {
  return new Set(
    inventoryValue.flags
      .filter((flag) => flag.type === "variant" && flag.runtimeManaged === true)
      .map((flag) => flag.key),
  );
}

const defaultRuntimeManagedVariantKeys =
  collectRuntimeManagedVariantKeys(managedFlagInventory);

export function runtimeManagedVariantKeys(
  inventoryValue: ManagedFlagInventory = managedFlagInventory,
): ReadonlySet<string> {
  return inventoryValue === managedFlagInventory
    ? defaultRuntimeManagedVariantKeys
    : collectRuntimeManagedVariantKeys(inventoryValue);
}
