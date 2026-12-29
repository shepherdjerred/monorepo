/**
 * Contracts for the Delivery model (`docs/model.md`). They are additive: the
 * running v1 system reads none of them until the cutover. `contract.ts`
 * stays the v1 surface; this entry carries the v2 shapes.
 */

export { canonicalJson } from "@shepherdjerred/ops-model/encoding/canonical-json.ts";
export {
  AdmissionSnapshotSchema,
  type AdmissionSnapshot,
} from "./admission-contract.ts";
export {
  DELIVERY_ENVIRONMENT_ANNOTATION,
  helmValues,
  renderApplication,
  type RenderArtifact,
  type RenderedApplication,
} from "./application-render.ts";
export {
  ApprovalStatusSchema,
  ApprovalV2InputSchema,
  ApprovalV2Schema,
  type ApprovalStatus,
  type ApprovalV2,
  type ApprovalV2Input,
} from "./approval-contract.ts";
export {
  CatalogDocumentSchema,
  RecipeRevisionSchema,
  catalogRevision,
  serviceLineage,
  type CatalogDocument,
  type RecipeRevision,
} from "./catalog-contract.ts";
export {
  AlarmSeveritySchema,
  DriftObservationSchema,
  FiringAlarmSchema,
  MONITOR_PLACEHOLDERS,
  MonitorObservationInputSchema,
  MonitorObservationSchema,
  MonitorOutcomeSchema,
  MonitorPolicySchema,
  MonitorQuerySchema,
  MonitorSchema,
  MonitorStateSchema,
  MonitorStatusSchema,
  SelfHealingSchema,
  WatchingMonitorSchema,
  monitorOutcome,
  renderMonitorQuery,
  unknownMonitorPlaceholders,
  type DriftObservation,
  type FiringAlarm,
  type Monitor,
  type MonitorObservation,
  type MonitorObservationInput,
  type MonitorState,
  type MonitorStatus,
  type WatchingMonitor,
} from "./monitor-contract.ts";
export { recipeFromPipeline } from "./recipe-adapter.ts";
export {
  recipeComponents,
  recipeInstances,
  recipeRunners,
} from "./recipe-bindings.ts";
export {
  ApplicationBodySchema,
  ArtifactParameterFormatSchema,
  ChannelRecipeSchema,
  ChannelStoreSchema,
  CompoundRecipeSchema,
  KubernetesApplicationRecipeSchema,
  OperatorRunRecipeSchema,
  OracleSchema,
  ProbeSchema,
  RecipeDefinitionSchema,
  StaticSiteRecipeSchema,
  TofuRecipeSchema,
  TofuStepKindSchema,
  artifactParameterComponent,
  helmSource,
  renderArtifactParameter,
  type ApplicationBody,
  type ArtifactParameter,
  type ArtifactParameterFormat,
  type GitSource,
  type HelmSource,
  type RecipeDefinition,
  type RecipeKind,
} from "./recipe-contract.ts";
export { KubernetesStepSchema, type KubernetesStep } from "./recipe-steps.ts";
export {
  RunnerReferenceSchema,
  TargetInstanceSchema,
  type RunnerReference,
} from "./recipe-target.ts";
export {
  applicationsOf,
  forumReleaseOf,
  minecraftUpgradeOf,
  siteReleaseOf,
  stepApplicationOf,
  stepRecipeOf,
  workerRolloutOf,
} from "./recipe-view.ts";
export {
  EXECUTOR_CAPABILITIES_HEADER,
  PROVES_SOURCE_ACCEPTANCE,
} from "./record-contract.ts";
export {
  ApprovalQueueItemSchema,
  ApproveTofuPlanSchema,
  AttestationRequestSchema,
  CatalogReconcileResultSchema,
  CatalogStateSchema,
  DeploymentDetailV2Schema,
  DeploymentV2Schema,
  EnvironmentSelectionSchema,
  RecipeKindSchema,
  ReconcileMainCatalogRequestSchema,
  ReconcileMainCatalogResultSchema,
  RecoveryIntentRequestSchema,
  RetireServiceRequestSchema,
  ServiceLifecycleViewSchema,
  type ApprovalQueueItem,
  type ApproveTofuPlan,
  type AttestationRequest,
  type CatalogReconcileResult,
  type CatalogState,
  type DeploymentDetailV2,
  type DeploymentV2,
  type EnvironmentSelection,
  type ReconcileMainCatalogRequest,
  type ReconcileMainCatalogResult,
  type RecoveryIntentRequest,
  type RetireServiceRequest,
  type ServiceLifecycleView,
} from "./route-contract.ts";
export {
  RollbackCandidateSchema,
  RollbackCandidatesSchema,
  SelectionSchema,
  type RollbackCandidate,
  type RollbackCandidates,
  type Selection,
} from "./selection-contract.ts";
export {
  APPROVE_STEP_KEY,
  ATTESTATION_STEP_KEY,
  PLAN_APPROVAL_STAGE_KEY,
  attestationStageKey,
  isAwaitingHumanGate,
  mayHaveLiveMutation,
  stepStageKey,
  subRecipeStageKey,
} from "./stage-keys.ts";
export {
  CreateDeploymentV2Schema,
  DeploymentKindV2Schema,
  type CreateDeploymentV2,
  type DeploymentKindV2,
} from "#shared/deployment-request-contract.ts";
export {
  RecoveryIntentKindSchema,
  RecoveryIntentV2Schema,
  type RecoveryIntentKind,
  type RecoveryIntentV2,
} from "#shared/recovery-intent.ts";
export {
  ReviewedPruneListSchema,
  ReviewedPruneTargetSchema,
  type ReviewedPruneTarget,
} from "#shared/reviewed-prune-contract.ts";
