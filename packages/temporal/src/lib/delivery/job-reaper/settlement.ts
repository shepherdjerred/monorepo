import { z } from "zod";

const TERMINAL_DEPLOYMENT_STATUSES = new Set([
  "succeeded",
  "failed",
  "canceled",
]);
const SETTLED_INTENT_STATES = new Set(["succeeded", "failed"]);
const TERMINAL_IMAGE_REFRESH_INTENT_STATES = new Set([
  "succeeded",
  "failed",
  "canceled",
  "superseded",
]);

const NonEmptyStringSchema = z
  .string()
  .refine((value) => value.trim().length > 0);

const SettledImageRefreshIntentSchema = z.object({
  id: z.string().min(1),
  state: z.string().min(1),
});

const SettledPlatformRecoveryInspectionSchema = z.object({
  intent: z.object({
    id: NonEmptyStringSchema,
    deploymentId: NonEmptyStringSchema,
    status: NonEmptyStringSchema,
    finishedAt: NonEmptyStringSchema,
  }),
});

const RecoveryIntentInspectionSchema = z.object({
  outcome: z.string().optional(),
  status: z.string().optional(),
  settledAt: z.string().nullable().optional(),
  barrier: z.unknown().optional(),
  dispatchBarrier: z.unknown().optional(),
  barrierRestoredAt: z.string().nullable().optional(),
});

const SettledDeploymentInspectionSchema = z.object({
  deployment: z.object({
    id: z.string().min(1),
    status: z.string().min(1),
    recoveryRequired: z.boolean(),
    handoffAt: z.string().nullable().optional(),
  }),
  environment: z
    .object({
      activeDeploymentId: z.string().nullable(),
    })
    .optional(),
  recoveryIntents: z.array(RecoveryIntentInspectionSchema),
  contentRecoveries: z.array(RecoveryIntentInspectionSchema).default([]),
  platformRecoveries: z.array(RecoveryIntentInspectionSchema).default([]),
});

function isSettledState(value: string | undefined): boolean {
  return value === undefined || SETTLED_INTENT_STATES.has(value);
}

function isIntentBarrierRestored(
  intent: z.infer<typeof RecoveryIntentInspectionSchema>,
): boolean {
  const hasBarrier =
    (intent.dispatchBarrier ?? null) !== null ||
    (intent.barrier ?? null) !== null;
  return !hasBarrier || (intent.barrierRestoredAt ?? null) !== null;
}

function isRecoveryIntentSettled(
  intent: z.infer<typeof RecoveryIntentInspectionSchema>,
): boolean {
  if (intent.outcome === undefined && intent.status === undefined) {
    return false;
  }
  if (!isSettledState(intent.outcome) || !isSettledState(intent.status)) {
    return false;
  }
  if (intent.outcome !== undefined && intent.settledAt === null) {
    return false;
  }
  return isIntentBarrierRestored(intent);
}

/**
 * Fail-closed settlement check against `GET /api/v1/deployments/:id`.
 * Any schema mismatch, non-terminal deployment, `recoveryRequired: true`,
 * active/handoff state, pending recovery intent, or unrestored barrier returns `false`.
 */
export function isDeploymentSettledForJobReap(
  deploymentId: string,
  rawDetail: unknown,
): boolean {
  const parsed = SettledDeploymentInspectionSchema.safeParse(rawDetail);
  if (!parsed.success) {
    return false;
  }
  const { deployment, environment } = parsed.data;
  if (
    deployment.id !== deploymentId ||
    !TERMINAL_DEPLOYMENT_STATUSES.has(deployment.status) ||
    deployment.recoveryRequired ||
    (deployment.handoffAt ?? null) !== null ||
    environment?.activeDeploymentId === deploymentId
  ) {
    return false;
  }
  const allIntents = [
    ...parsed.data.recoveryIntents,
    ...parsed.data.contentRecoveries,
    ...parsed.data.platformRecoveries,
  ];
  return allIntents.every((intent) => isRecoveryIntentSettled(intent));
}

/**
 * Fail-closed settlement check against `GET /api/v1/image-refresh/intents/:id`.
 * Only terminal settled states (`succeeded`, `failed`, `canceled`, `superseded`)
 * allow reaping; `requested`, `bound`, mismatched IDs, or invalid payloads
 * return `false`.
 */
export function isImageRefreshIntentSettledForJobReap(
  intentId: string,
  rawDetail: unknown,
): boolean {
  const parsed = SettledImageRefreshIntentSchema.safeParse(rawDetail);
  if (!parsed.success) {
    return false;
  }
  return (
    parsed.data.id === intentId &&
    TERMINAL_IMAGE_REFRESH_INTENT_STATES.has(parsed.data.state)
  );
}

/**
 * Fail-closed settlement check against `GET /api/v1/platform-recovery/:id`.
 * Returns the parent `deploymentId` only when `intent.id === intentId`,
 * `intent.status` is settled (`succeeded` or `failed`), `intent.finishedAt` is
 * a non-empty string, and `intent.deploymentId` is a non-empty string. Any
 * schema mismatch, pending/unknown status, or missing timestamp returns
 * `undefined`.
 */
export function settledPlatformRecoveryDeploymentId(
  intentId: string,
  rawDetail: unknown,
): string | undefined {
  const parsed = SettledPlatformRecoveryInspectionSchema.safeParse(rawDetail);
  if (!parsed.success) {
    return undefined;
  }
  const { intent } = parsed.data;
  if (intent.id !== intentId || !SETTLED_INTENT_STATES.has(intent.status)) {
    return undefined;
  }
  return intent.deploymentId;
}
