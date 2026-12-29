import { z } from "zod";
import {
  ApprovalPolicySchema,
  EnvironmentRoleSchema,
  LifecycleSchema,
} from "@shepherdjerred/ops-model/catalog-document-shape.ts";
import {
  ArtifactVersionSchema,
  BuildSummarySchema,
  IdentifierSchema,
  type PublishBuildSchema,
} from "./artifact-contract.ts";
import {
  ContentRecoveryIntentSchema,
  ContentSettlementFingerprintsSchema,
} from "./content-recovery-contract.ts";
import type { CreateDeploymentSchema } from "./deployment-request-contract.ts";
import { EvidenceInputSchema, EvidenceSchema } from "./evidence-contract.ts";
import {
  ForumBaselineIntentSchema,
  ForumRecoveredRuntimeSchema,
} from "./forum-contract.ts";
import { ApprovalV2Schema } from "./model/approval-contract.ts";
import {
  ConfigurationRevisionSchema,
  ExecutorIdentitySchema,
  PipelineRevisionSchema,
} from "./model/record-contract.ts";
import type { PipelineDefinitionSchema } from "./pipeline-contract.ts";
import {
  PlatformRecoveryIntentSchema,
  platformRecoveryContextSchema,
} from "./platform-recovery-contract.ts";
import {
  WorkerPoolSnapshotSchema,
  WorkerPoolStateSchema,
} from "./worker-contract.ts";
import { WorkerRecoveryIntentSchema } from "./worker-recovery-contract.ts";
import type {
  WorkerRolloutActionSchema,
  WorkerRolloutPlanSchema,
} from "./worker-rollout-contract.ts";
import {
  DeploymentSchema,
  executionFacts,
} from "#shared/model/deployment-contract.ts";

export {
  ApprovalPolicySchema,
  EnvironmentRoleSchema,
  LifecycleSchema,
} from "@shepherdjerred/ops-model/catalog-document-shape.ts";
export {
  AcquireUpstreamArtifactSchema,
  ArtifactAcquisitionSchema,
  ArtifactInputSchema,
  ArtifactOriginSchema,
  ArtifactVersionSchema,
  BuildSummarySchema,
  FindQualifiedArtifactSchema,
  IdentifierSchema,
  LatestQualifiedArtifactQuerySchema,
  LatestRetainableArtifactQuerySchema,
  PlatformChangesSchema,
  PublishBuildSchema,
  type AcquireUpstreamArtifact,
  type ArtifactOrigin,
  type FindQualifiedArtifact,
  type LatestQualifiedArtifactQuery,
  type LatestRetainableArtifactQuery,
} from "./artifact-contract.ts";
export {
  AdmitContentRecoveryRepairSchema,
  CompleteContentRecoverySchema,
  ContentBarrierRestorationSchema,
  ContentRecoveryIntentSchema,
  ContentRecoveryNativeReceiptSchema,
  ContentRecoveryOwnershipSchema,
  DispatchBarrierSchema,
  RequestContentRecoverySchema,
  type AdmitContentRecoveryRepair,
  type CompleteContentRecovery,
  type ContentBarrierRestoration,
  type ContentRecoveryIntent,
  type ContentRecoveryNativeReceipt,
  type ContentRecoveryOwnership,
  type DispatchBarrier,
  type RequestContentRecovery,
} from "./content-recovery-contract.ts";
export {
  ControlPlaneAcceptanceSchema,
  ControlPlaneUpgradeSnapshotSchema,
  RequestControlPlaneUpgradeSchema,
  type ControlPlaneUpgradeSnapshot,
  type RequestControlPlaneUpgrade,
} from "./control-plane-contract.ts";
export { CreateDeploymentSchema } from "./deployment-request-contract.ts";
export { EvidenceInputSchema, EvidenceSchema } from "./evidence-contract.ts";
export {
  CompleteForumBaselineSchema,
  FailForumBaselineSchema,
  ForumBaselineIntentSchema,
  ForumBaselineProofSchema,
  ForumBaselineSnapshotSchema,
  ForumRecoveredRuntimeSchema,
  ForumRuntimeStatusSchema,
  PublishForumBundleSchema,
  QualifiedForumBundleQuerySchema,
  RequestForumBaselineSchema,
  type CompleteForumBaseline,
  type ForumBaselineIntent,
  type ForumBaselineProof,
  type ForumBaselineSnapshot,
  type ForumRecoveredRuntime,
  type PublishForumBundle,
  type QualifiedForumBundleQuery,
  type RequestForumBaseline,
} from "./forum-contract.ts";
export { MonitorStateSchema } from "./model/monitor-contract.ts";
export {
  ConfigurationRevisionSchema,
  ExecutorIdentitySchema,
  LegacyPipelineRevisionSchema,
  PipelineRevisionSchema,
  type ConfigurationRevision,
  type ExecutorIdentity,
  type StoredRecipeDefinition,
} from "./model/record-contract.ts";
export {
  OwnershipHandoverContextSchema,
  OwnershipHandoverTargetSchema,
  type OwnershipHandoverContext,
  type OwnershipHandoverTarget,
} from "./ownership-contract.ts";
export { PipelineDefinitionSchema } from "./pipeline-contract.ts";
export {
  CreatePlatformDeploymentSchema,
  EncryptedTofuPlanSchema,
  PlatformReleaseSnapshotSchema,
  RecordTofuPlanSchema,
  TofuPlanReceiptSchema,
  type CreatePlatformDeployment,
  type PlatformReleaseSnapshot,
  type RecordTofuPlan,
  type TofuPlanReceipt,
} from "./platform-contract.ts";
export {
  AdmitPlatformRecoveryApplySchema,
  ApprovePlatformRecoveryPlanSchema,
  CompletePlatformRecoverySchema,
  FailPlatformRecoverySchema,
  PlatformRecoveryIntentSchema,
  PlatformRecoveryNativeReceiptSchema,
  PlatformRecoveryPlanReceiptSchema,
  RecordPlatformRecoveryPlanSchema,
  RequestPlatformRecoverySchema,
  type AdmitPlatformRecoveryApply,
  type ApprovePlatformRecoveryPlan,
  type CompletePlatformRecovery,
  type PlatformRecoveryIntent,
  type PlatformRecoveryNativeReceipt,
  type PlatformRecoveryPlanReceipt,
  type RecordPlatformRecoveryPlan,
  type RequestPlatformRecovery,
} from "./platform-recovery-contract.ts";
export {
  StaticSitePolicySchema,
  type StaticSitePolicy,
} from "./static-site-contract.ts";
export {
  BATCH_WORKER_RETIREMENT_LIMIT,
  BatchWorkerRetirementClaimSchema,
  RegisterWorkerVersionSchema,
  RetireWorkerVersionSchema,
  WorkerHostSpecificationSchema,
  WorkerPoolSnapshotSchema,
  WorkerPoolStateSchema,
  WorkerPoolTargetSchema,
  WorkerRetirementClaimSchema,
  WorkerVersionSchema,
  retiringWorkerIdsOf,
  workerHostSpecification,
  type AnyWorkerRetirementClaim,
  type BatchWorkerRetirementClaim,
  type RegisterWorkerVersion,
  type RetireWorkerVersion,
  type WorkerHostSpecification,
  type WorkerPoolSnapshot,
  type WorkerPoolTarget,
  type WorkerRetirementClaim,
  type WorkerRetirementClaimEntry,
  type WorkerVersion,
} from "./worker-contract.ts";
export {
  CompleteWorkerRecoverySchema,
  FailWorkerRecoverySchema,
  RequestWorkerRecoverySchema,
  WORKER_RECOVERY_OBSERVATION_BOUNDS,
  WorkerRecoveryIntentSchema,
  WorkerRecoveryObservationSchema,
  type CompleteWorkerRecovery,
  type RequestWorkerRecovery,
  type WorkerRecoveryIntent,
  type WorkerRecoveryObservation,
} from "./worker-recovery-contract.ts";
export {
  WorkerRolloutActionSchema,
  WorkerRolloutPlanSchema,
} from "./worker-rollout-contract.ts";
export {
  DeploymentSchema,
  DeploymentStatusSchema,
} from "#shared/model/deployment-contract.ts";

const TimestampSchema = z.iso.datetime();
export const ComposeVersionSetSchema = z
  .object({
    requestId: IdentifierSchema,
    serviceId: IdentifierSchema,
    baseRevisionId: IdentifierSchema.optional(),
    components: z.record(IdentifierSchema, IdentifierSchema),
  })
  .strict()
  .refine(
    (value) => Object.keys(value.components).length > 0,
    "At least one component is required",
  );
export const VersionSetRevisionSchema = z.object({
  id: IdentifierSchema,
  serviceId: IdentifierSchema,
  revision: z.number().int().positive(),
  baseRevisionId: IdentifierSchema.nullable(),
  lineage: z.string().regex(/^[a-f0-9]{64}$/u),
  /** Zero-padded `major.minor`; lexicographic order is the order key (B4). Null for manual sets. */
  orderKey: z
    .string()
    .regex(/^\d{10}\.\d{10}$/u)
    .nullable(),
  components: z.record(z.string(), ArtifactVersionSchema),
  createdAt: TimestampSchema,
});
export const RegisterEnvironmentSchema = z
  .object({
    id: IdentifierSchema,
    serviceId: IdentifierSchema,
    name: z.string().min(1).max(100),
    application: IdentifierSchema.optional(),
    pipelineRevisionId: IdentifierSchema,
    configurationRevision: z.string().min(1).max(160),
    configuration: z.record(z.string(), z.string()),
    automatic: z.boolean().default(false),
    promotionSourceEnvironmentId: IdentifierSchema.optional(),
    role: EnvironmentRoleSchema.default("durable"),
    approvalPolicy: ApprovalPolicySchema.default("none"),
  })
  .strict();
export const EnvironmentSchema = z.object({
  id: IdentifierSchema,
  serviceId: IdentifierSchema,
  name: z.string().min(1).max(100),
  application: IdentifierSchema.nullable(),
  pipelineRevisionId: IdentifierSchema,
  declaredConfigurationId: IdentifierSchema,
  automatic: z.boolean(),
  automaticSuppressedThroughRevision: z.number().int().nonnegative().default(0),
  promotionSourceEnvironmentId: IdentifierSchema.nullable(),
  role: EnvironmentRoleSchema,
  lifecycle: LifecycleSchema,
  approvalPolicy: ApprovalPolicySchema,
  durableParentId: IdentifierSchema.nullable().default(null),
  generation: z.number().int().nonnegative(),
  desiredVersionSetRevisionId: IdentifierSchema.nullable(),
  observedVersionSetRevisionId: IdentifierSchema.nullable(),
  acceptedVersionSetRevisionId: IdentifierSchema.nullable(),
  acceptedDeploymentId: IdentifierSchema.nullable(),
  observedAt: TimestampSchema.nullable(),
  activeDeploymentId: IdentifierSchema.nullable(),
  createdAt: TimestampSchema,
});
export const RecoverDeploymentSchema = z
  .object({ operationId: z.uuid(), reason: z.string().min(20).max(4000) })
  .strict();
export const StageInputSchema = z
  .object({
    key: IdentifierSchema,
    status: z.enum(["running", "succeeded", "failed"]),
    operationId: z.string().min(1),
    message: z.string().max(4000),
    evidence: z.array(EvidenceInputSchema).default([]),
  })
  .strict();
/**
 * An executor's stage write: the stage plus the writing Workflow execution,
 * which must be the deployment's owner once one is recorded (D7). The
 * identity proves ownership and is not part of the recorded stage.
 */
export const StageRequestSchema = StageInputSchema.extend({
  executor: ExecutorIdentitySchema.optional(),
}).strict();
export type StageRequest = z.infer<typeof StageRequestSchema>;
export const StageSchema = StageInputSchema.omit({ evidence: true }).extend({
  id: IdentifierSchema,
  deploymentId: IdentifierSchema,
  startedAt: TimestampSchema.nullable().default(null),
  updatedAt: TimestampSchema,
});
export const FinishDeploymentSchema = z
  .object({
    status: z.enum(["succeeded", "failed", "canceled"]),
    message: z.string().min(1).max(4000),
    observedRevisionId: IdentifierSchema.optional(),
    recoveryRequired: z.boolean().default(false),
    evidence: z.array(EvidenceInputSchema).default([]),
    /** The finishing executor's Workflow execution; required once one owns the deployment (D7). */
    executor: ExecutorIdentitySchema.optional(),
  })
  .strict();
export const DeploymentDetailSchema = z.object({
  forumRecoveredRuntime: ForumRecoveredRuntimeSchema.nullable().default(null),
  deployment: DeploymentSchema,
  ...executionFacts,
  environment: EnvironmentSchema,
  versionSet: VersionSetRevisionSchema,
  previousAcceptedVersionSet: VersionSetRevisionSchema.nullable().default(null),
  /** Frozen recipe of the previously accepted selection, for recovery proof. */
  previousAcceptedPipeline: PipelineRevisionSchema.nullable().default(null),
  pipeline: PipelineRevisionSchema,
  configuration: ConfigurationRevisionSchema,
  /** The configuration of the selection this deployment moves away from (4.9). */
  previousAcceptedConfiguration:
    ConfigurationRevisionSchema.nullable().default(null),
  evidence: z.array(EvidenceSchema),
  approval: ApprovalV2Schema.nullable().default(null),
  stages: z.array(StageSchema),
  /** Whether the adapter enables self-heal on this selection once accepted (T4). */
  selfHeals: z.boolean().default(false),
  platformRecoveries: z.array(PlatformRecoveryIntentSchema).default([]),
  contentRecoveries: z.array(ContentRecoveryIntentSchema).default([]),
});
export const ContentRecoveryContextSchema = z.object({
  intent: ContentRecoveryIntentSchema,
  deployment: DeploymentDetailSchema,
  priorDeployment: DeploymentDetailSchema.nullable(),
  expectedSettlements: ContentSettlementFingerprintsSchema,
  recoveryHistory: z.array(ContentRecoveryIntentSchema),
});
export type ContentRecoveryContext = z.infer<
  typeof ContentRecoveryContextSchema
>;
export const WorkerRecoveryContextSchema = z.object({
  intent: WorkerRecoveryIntentSchema,
  deployment: DeploymentDetailSchema,
  pool: WorkerPoolStateSchema,
});
export const ForumBaselineContextSchema = z.object({
  intent: ForumBaselineIntentSchema,
  environment: EnvironmentSchema,
  pipeline: PipelineRevisionSchema,
  image: ArtifactVersionSchema,
  bundle: ArtifactVersionSchema,
});
export type ForumBaselineContext = z.infer<typeof ForumBaselineContextSchema>;
export const PlatformRecoveryContextSchema = platformRecoveryContextSchema(
  DeploymentDetailSchema,
);
export type PlatformRecoveryContext = z.infer<
  typeof PlatformRecoveryContextSchema
>;
export type WorkerRecoveryContext = z.infer<typeof WorkerRecoveryContextSchema>;
export const OverviewSchema = z.object({
  environments: z.array(EnvironmentSchema),
  deployments: z.array(DeploymentSchema),
  versionSets: z.array(VersionSetRevisionSchema),
  artifacts: z.array(ArtifactVersionSchema),
  builds: z.array(BuildSummarySchema).default([]),
  forumBaselines: z.array(ForumBaselineIntentSchema).default([]),
});
export const ApiErrorSchema = z.object({
  error: z.object({
    code: z.string(),
    message: z.string(),
    requestId: z.string(),
  }),
});
export const PrincipalSchema = z.object({
  id: z.string().min(1),
  kind: z.enum(["human", "machine"]),
  scopes: z.array(
    z.enum([
      "read",
      "publish",
      "reconcile-catalog",
      "deploy",
      "approve",
      "execute",
      "admin",
      // Operator-run stage attestations; never held with `execute` (X13).
      "attest",
    ]),
  ),
});
export type ArtifactVersion = z.infer<typeof ArtifactVersionSchema>;
export type VersionSetRevision = z.infer<typeof VersionSetRevisionSchema>;
export type Environment = z.infer<typeof EnvironmentSchema>;
export type Deployment = z.infer<typeof DeploymentSchema>;
export type DeploymentDetail = z.infer<typeof DeploymentDetailSchema>;
export type Overview = z.infer<typeof OverviewSchema>;
export type PipelineRevision = z.infer<typeof PipelineRevisionSchema>;
export type PipelineDefinition = z.infer<typeof PipelineDefinitionSchema>;
export type Principal = z.infer<typeof PrincipalSchema>;
export type EvidenceInput = z.infer<typeof EvidenceInputSchema>;
export type PublishBuild = z.input<typeof PublishBuildSchema>;
export type ComposeVersionSet = z.infer<typeof ComposeVersionSetSchema>;
export type CreateDeployment = z.infer<typeof CreateDeploymentSchema>;
export type RegisterEnvironment = z.infer<typeof RegisterEnvironmentSchema>;
export type RegisterEnvironmentInput = z.input<
  typeof RegisterEnvironmentSchema
>;
export type StageInput = z.infer<typeof StageInputSchema>;
export type FinishDeployment = z.infer<typeof FinishDeploymentSchema>;
export function deliveryWorkflowId(deploymentId: string) {
  return `delivery/${deploymentId}`;
}
/** The one successor executor of a handed-off self-hosted deployment (D8). */
export function deliverySuccessorWorkflowId(deploymentId: string) {
  return `delivery/${deploymentId}/successor`;
}
export type WorkerRolloutPlan = z.infer<typeof WorkerRolloutPlanSchema>;
export type WorkerRolloutAction = z.infer<typeof WorkerRolloutActionSchema>;
export const WorkerRolloutSnapshotSchema = z.object({
  deployment: z.object({
    id: IdentifierSchema,
    workerSnapshot: WorkerPoolSnapshotSchema.nullable().default(null),
  }),
  pipeline: PipelineRevisionSchema,
  versionSet: VersionSetRevisionSchema,
});
export type WorkerRolloutSnapshot = z.infer<typeof WorkerRolloutSnapshotSchema>;
export function diffVersionSets(
  from: VersionSetRevision | null,
  to: VersionSetRevision,
) {
  const components = [
    ...new Set([
      ...Object.keys(from?.components ?? {}),
      ...Object.keys(to.components),
    ]),
  ].sort();
  return components.flatMap((component) => {
    const before = from?.components[component] ?? null;
    const after = to.components[component] ?? null;
    return before?.id === after?.id ? [] : [{ component, before, after }];
  });
}
