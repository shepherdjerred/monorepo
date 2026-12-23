import inventory from "@shepherdjerred/feature-flags/managed-flag-inventory.json" with { type: "json" };
import { z } from "zod";
import { flagDeployments, type FlagDeployment } from "./deployments.ts";
import { validateManagedFlagInventory } from "./inventory-validators.ts";
import { classifyManagedBoolean } from "./rollout-state.ts";
import type { ManagedBooleanFlagKey } from "./managed-flag-keys.generated.ts";

export type ManagedFlagType = "boolean" | "variant";

const TrackerIssueSchema = z.string().regex(/^AI-[1-9]\d*$/u);
const ExperimentIdSchema = z.uuid();

const BaseExceptionFields = {
  environment: z.string().min(1),
  reason: z.string().trim().min(1),
};

export const DefaultOffExceptionSchema = z.discriminatedUnion("status", [
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("implementing"),
    issue: TrackerIssueSchema,
    enableWhen: z.string().trim().min(1),
    reviewBy: z.iso.date(),
    whereToTest: z.string().trim().min(1).optional(),
    experimentId: ExperimentIdSchema.optional(),
  }),
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("rollout_gated"),
    issue: TrackerIssueSchema,
    enableWhen: z.string().trim().min(1),
    reviewBy: z.iso.date(),
    experimentId: ExperimentIdSchema.optional(),
    whereToTest: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("product_review"),
    enableWhen: z.string().trim().min(1),
    whereToTest: z.string().trim().min(1).optional(),
    issue: TrackerIssueSchema.optional(),
    reviewBy: z.iso.date().optional(),
    experimentId: ExperimentIdSchema.optional(),
  }),
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("beta_only"),
    enableWhen: z.string().trim().min(1),
    issue: TrackerIssueSchema.optional(),
    reviewBy: z.iso.date().optional(),
    whereToTest: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("parked"),
    enableWhen: z.string().trim().min(1),
    issue: TrackerIssueSchema.optional(),
    reviewBy: z.iso.date().optional(),
  }),
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("entitlement"),
    issue: TrackerIssueSchema.optional(),
    enableWhen: z.string().trim().min(1).optional(),
  }),
  z.strictObject({
    ...BaseExceptionFields,
    status: z.literal("no_deployed_consumer"),
    enableWhen: z.string().trim().min(1),
    issue: TrackerIssueSchema.optional(),
  }),
]);
export type DefaultOffException = z.infer<typeof DefaultOffExceptionSchema>;

const ManagedFlagConstraintSchema = z.object({
  type: z.string().min(1),
  property: z.string().min(1),
  operator: z.string().min(1),
  value: z.string().min(1),
});

const ManagedFlagSegmentSchema = z.object({
  key: z.string().min(1),
  matchType: z.string().min(1),
  constraints: z.array(ManagedFlagConstraintSchema),
});

const ManagedFlagRuleSchema = z.object({
  rank: z.number().int().nonnegative(),
  segmentOperator: z.string().min(1),
  segments: z.array(ManagedFlagSegmentSchema),
  distributions: z.array(
    z.object({
      variantKey: z.string().min(1),
      rollout: z.number().min(0).max(100),
      variantAttachment: z.string(),
    }),
  ),
});

const ManagedFlagThresholdRolloutSchema = z.object({
  rank: z.number().int().nonnegative(),
  percentage: z.number().min(0).max(100),
  result: z.boolean(),
});

export const ManagedFlagRolloutSchema = z.object({
  segmentKey: z.string().min(1),
  segmentOperator: z.string().min(1),
  matchType: z.string().min(1),
  constraints: z.array(ManagedFlagConstraintSchema),
  result: z.boolean(),
});

const ManagedFlagBehaviorFields = {
  rollouts: z.array(ManagedFlagRolloutSchema),
  rules: z.array(ManagedFlagRuleSchema),
  thresholdRollouts: z.array(ManagedFlagThresholdRolloutSchema),
};

const ManagedFlagMetadataFields = {
  key: z.string().min(1),
  owner: z.string().min(1),
  namespace: z.string().min(1),
  source: z.string().min(1),
  purpose: z.string().min(1),
};

const ManagedFlagSchema = z.discriminatedUnion("type", [
  z.object({
    ...ManagedFlagMetadataFields,
    ...ManagedFlagBehaviorFields,
    type: z.literal("boolean"),
    rules: ManagedFlagBehaviorFields.rules.max(
      0,
      "boolean flag cannot have variant rules",
    ),
    default: z.boolean(),
    defaultOffExceptions: z.array(DefaultOffExceptionSchema).optional(),
  }),
  z.object({
    ...ManagedFlagMetadataFields,
    ...ManagedFlagBehaviorFields,
    type: z.literal("variant"),
    default: z.string().min(1),
    defaultOffExceptions: z.never().optional(),
  }),
]);

const ManagedFlagOverrideSchema = z.discriminatedUnion("type", [
  z.object({
    key: z.string().min(1),
    ...ManagedFlagBehaviorFields,
    type: z.literal("boolean"),
    rules: ManagedFlagBehaviorFields.rules.max(
      0,
      "boolean flag cannot have variant rules",
    ),
    default: z.boolean(),
  }),
  z.object({
    key: z.string().min(1),
    ...ManagedFlagBehaviorFields,
    type: z.literal("variant"),
    default: z.string().min(1),
  }),
]);

const ManagedEnvironmentSchema = z.object({
  key: z.string().min(1),
  overrides: z.array(ManagedFlagOverrideSchema),
});

const ManagedNamespaceSchema = z.object({
  key: z.string().min(1),
  name: z.string().min(1),
  description: z.string().min(1),
});

const ManagedFlagInventoryBaseSchema = z.object({
  version: z.literal(3),
  namespaces: z.array(ManagedNamespaceSchema).min(1),
  environments: z.array(ManagedEnvironmentSchema).min(1),
  flags: z.array(ManagedFlagSchema).min(1),
  exemptions: z.array(
    z.object({
      category: z.string().min(1),
      controls: z.array(z.string().min(1)),
      reason: z.string().min(1),
    }),
  ),
});

type ManagedFlagInventoryValue = z.infer<typeof ManagedFlagInventoryBaseSchema>;

export const ManagedFlagInventorySchema =
  ManagedFlagInventoryBaseSchema.superRefine(validateManagedFlagInventory);

export type ManagedFlag = z.infer<typeof ManagedFlagSchema>;
export type ManagedEnvironment = z.infer<typeof ManagedEnvironmentSchema>;
export type ManagedNamespace = z.infer<typeof ManagedNamespaceSchema>;
export type ManagedFlagInventory = ManagedFlagInventoryValue;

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
