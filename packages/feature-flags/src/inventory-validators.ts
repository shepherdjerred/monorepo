import type { z } from "zod";
import { classifyManagedBoolean } from "./rollout-state.ts";
import type { ManagedFlagInventory } from "./managed-flag-inventory.ts";

type InventoryRefinementContext = z.core.$RefinementCtx<ManagedFlagInventory>;

function flagSegments(flag: ManagedFlagInventory["flags"][number]) {
  return [
    ...flag.rollouts.map((rollout) => ({
      key: rollout.segmentKey,
      matchType: rollout.matchType,
      constraints: rollout.constraints,
    })),
    ...flag.rules.flatMap((rule) => rule.segments),
  ];
}

function validateNamespaces(
  value: ManagedFlagInventory,
  context: InventoryRefinementContext,
): Set<string> {
  const namespaceKeys = new Set<string>();
  for (const [namespaceIndex, namespace] of value.namespaces.entries()) {
    if (namespaceKeys.has(namespace.key)) {
      context.addIssue({
        code: "custom",
        message: `duplicate managed namespace: ${namespace.key}`,
        path: ["namespaces", namespaceIndex, "key"],
      });
    }
    namespaceKeys.add(namespace.key);
  }
  return namespaceKeys;
}

function validateFlags(
  value: ManagedFlagInventory,
  namespaceKeys: ReadonlySet<string>,
  context: InventoryRefinementContext,
): Map<string, ManagedFlagInventory["flags"][number]> {
  const flagsByKey = new Map(value.flags.map((flag) => [flag.key, flag]));
  if (flagsByKey.size !== value.flags.length) {
    context.addIssue({
      code: "custom",
      message: "duplicate managed flag key",
      path: ["flags"],
    });
  }

  const namespacesWithFlags = new Set<string>();
  const segmentDefinitions = new Map<string, string>();
  for (const [flagIndex, flag] of value.flags.entries()) {
    if (!namespaceKeys.has(flag.namespace)) {
      context.addIssue({
        code: "custom",
        message: `unknown managed namespace: ${flag.namespace}`,
        path: ["flags", flagIndex, "namespace"],
      });
    }
    namespacesWithFlags.add(flag.namespace);
    for (const segment of flagSegments(flag)) {
      const identity = `${flag.namespace}/${segment.key}`;
      const definition = JSON.stringify({
        matchType: segment.matchType,
        constraints: segment.constraints,
      });
      const existing = segmentDefinitions.get(identity);
      if (existing !== undefined && existing !== definition) {
        context.addIssue({
          code: "custom",
          message: `conflicting managed segment definition: ${identity}`,
          path: ["flags", flagIndex],
        });
      }
      segmentDefinitions.set(identity, definition);
    }
  }
  for (const [namespaceIndex, namespace] of value.namespaces.entries()) {
    if (!namespacesWithFlags.has(namespace.key)) {
      context.addIssue({
        code: "custom",
        message: `managed namespace has no flags: ${namespace.key}`,
        path: ["namespaces", namespaceIndex, "key"],
      });
    }
  }
  return flagsByKey;
}

function validateEnvironments(
  value: ManagedFlagInventory,
  flagsByKey: ReadonlyMap<string, ManagedFlagInventory["flags"][number]>,
  context: InventoryRefinementContext,
): void {
  const environmentKeys = new Set<string>();
  for (const [environmentIndex, environment] of value.environments.entries()) {
    if (environmentKeys.has(environment.key)) {
      context.addIssue({
        code: "custom",
        message: `duplicate managed environment: ${environment.key}`,
        path: ["environments", environmentIndex, "key"],
      });
    }
    environmentKeys.add(environment.key);

    const overrideKeys = new Set<string>();
    for (const [overrideIndex, override] of environment.overrides.entries()) {
      const path = [
        "environments",
        environmentIndex,
        "overrides",
        overrideIndex,
        "key",
      ];
      if (overrideKeys.has(override.key)) {
        context.addIssue({
          code: "custom",
          message: `duplicate override key: ${override.key}`,
          path,
        });
      }
      overrideKeys.add(override.key);

      const baseline = flagsByKey.get(override.key);
      if (baseline === undefined) {
        context.addIssue({
          code: "custom",
          message: `unknown override key: ${override.key}`,
          path,
        });
      } else if (baseline.type !== override.type) {
        context.addIssue({
          code: "custom",
          message: `override type mismatch for ${override.key}: expected ${baseline.type}, got ${override.type}`,
          path: [
            "environments",
            environmentIndex,
            "overrides",
            overrideIndex,
            "type",
          ],
        });
      }
    }
  }
}

function validateFlagExceptions(
  value: ManagedFlagInventory,
  flag: Extract<ManagedFlagInventory["flags"][number], { type: "boolean" }>,
  flagIndex: number,
  context: InventoryRefinementContext,
): void {
  const seen = new Set<string>();
  for (const [index, exception] of (
    flag.defaultOffExceptions ?? []
  ).entries()) {
    const path = ["flags", flagIndex, "defaultOffExceptions", index];
    const environment = value.environments.find(
      (e) => e.key === exception.environment,
    );
    if (environment === undefined) {
      context.addIssue({
        code: "custom",
        message: "unknown exception environment",
        path,
      });
      continue;
    }
    if (seen.has(exception.environment))
      context.addIssue({
        code: "custom",
        message: "duplicate exception environment",
        path,
      });
    seen.add(exception.environment);
    const override = environment.overrides.find((o) => o.key === flag.key);
    if (override !== undefined && override.type !== "boolean") continue;
    if (classifyManagedBoolean({ ...flag, ...override }) === "on")
      context.addIssue({
        code: "custom",
        message: "obsolete default-off exception for an always-on flag",
        path,
      });
  }
}

export function validateManagedFlagInventory(
  value: ManagedFlagInventory,
  context: InventoryRefinementContext,
): void {
  const namespaceKeys = validateNamespaces(value, context);
  const flagsByKey = validateFlags(value, namespaceKeys, context);
  validateEnvironments(value, flagsByKey, context);
  for (const [flagIndex, flag] of value.flags.entries()) {
    if (flag.type === "boolean")
      validateFlagExceptions(value, flag, flagIndex, context);
  }
}
