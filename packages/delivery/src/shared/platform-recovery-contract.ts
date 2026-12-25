import { RecoveryIntentSchema } from "./recovery-intent.ts";
import { z } from "zod";
import {
  StoredTofuStackSchema,
  TofuStackSchema,
} from "@shepherdjerred/ops-model/platform-policy.ts";
import { IdentifierSchema } from "./artifact-contract.ts";
import {
  TofuPlanReceiptSchema,
  SavedPlanFieldsSchema,
  EncryptedTofuPlanSchema,
  validSavedPlanWindow,
} from "./platform-contract.ts";
const Hash = z.string().regex(/^[a-f0-9]{64}$/u);
const Generation = z.number().int().nonnegative();
const EventId = z.string().regex(/^[1-9]\d{0,18}$/u);
const beforeEvent = (left: string, right: string) =>
  left.length === right.length ? left < right : left.length < right.length;
export const PlatformRecoveryExecutionSourceSchema = z.strictObject({
  artifactId: IdentifierSchema,
  buildId: IdentifierSchema,
  sourceRevision: z.string().regex(/^[a-f0-9]{40}$/u),
  imageDigest: z.string().regex(/^sha256:[a-f0-9]{64}$/u),
  acceptedDeploymentId: IdentifierSchema,
});
export const ApprovalWaitFailureSchema = z
  .strictObject({
    workflowId: IdentifierSchema,
    runId: z.uuid(),
    historySha256: Hash,
    scheduledEventId: EventId,
    failedEventId: EventId,
    closedEventId: EventId,
    requestId: z.uuid(),
  })
  .refine(
    (proof) =>
      beforeEvent(proof.scheduledEventId, proof.failedEventId) &&
      beforeEvent(proof.failedEventId, proof.closedEventId),
    "Approval failure evidence must be ordered in the original Workflow history",
  );
const StoredPlatformRecoveryPlanReceiptSchema = SavedPlanFieldsSchema.extend({
  schema: z.literal("delivery-tofu-recovery-plan/v1"),
  recoveryIntentId: IdentifierSchema,
  stack: StoredTofuStackSchema,
}).refine(
  validSavedPlanWindow,
  "A saved recovery plan expires within 24 hours of creation",
);
export const PlatformRecoveryPlanReceiptSchema =
  StoredPlatformRecoveryPlanReceiptSchema.safeExtend({
    stack: TofuStackSchema,
  });
export type PlatformRecoveryPlanReceipt = z.infer<
  typeof PlatformRecoveryPlanReceiptSchema
>;
export const RecordPlatformRecoveryPlanSchema = z
  .object({
    receipt: PlatformRecoveryPlanReceiptSchema,
    encryptedPlan: EncryptedTofuPlanSchema,
    approvalWaitFailure: ApprovalWaitFailureSchema.optional(),
  })
  .strict();
export type RecordPlatformRecoveryPlan = z.infer<
  typeof RecordPlatformRecoveryPlanSchema
>;
export const PlatformRecoveryNativeReceiptSchema = z
  .object({
    action: z.enum(["inspect", "plan", "apply"]),
    receipt: TofuPlanReceiptSchema.shape.nativeJob,
  })
  .strict();
export type PlatformRecoveryNativeReceipt = z.infer<
  typeof PlatformRecoveryNativeReceiptSchema
>;
export const ApprovePlatformRecoveryPlanSchema = z
  .object({
    planFingerprint: Hash,
    decision: z.enum(["approved", "rejected"]),
    reason: z.string().trim().min(1).max(4000),
  })
  .strict();
export type ApprovePlatformRecoveryPlan = z.infer<
  typeof ApprovePlatformRecoveryPlanSchema
>;
export const PlatformRecoveryPlanApprovalSchema =
  ApprovePlatformRecoveryPlanSchema.extend({
    actorId: z.string().min(1),
    createdAt: z.iso.datetime(),
  });
export const RequestPlatformRecoverySchema = z
  .object({
    requestId: IdentifierSchema,
    expectedEnvironmentGeneration: Generation,
    reason: z.string().trim().min(20).max(4000),
    failedApprovalProof: z.literal(true).optional(),
  })
  .strict();
export type RequestPlatformRecovery = z.infer<
  typeof RequestPlatformRecoverySchema
>;
export const PlatformRecoveryIntentSchema = RecoveryIntentSchema.extend({
  executionSource: PlatformRecoveryExecutionSourceSchema.optional(),
  /**
   * The qualified executor whose recovery harness a model tofu recovery Job
   * checks out. The stack still comes from the deployment's frozen archive;
   * its frozen source may predate the Jobs the harness must prove. Unlike
   * `executionSource`, it grants and refuses no recovery action.
   */
  jobExecutor: PlatformRecoveryExecutionSourceSchema.optional(),
  approvalWaitFailure: ApprovalWaitFailureSchema.optional(),
  nativeReceipts: z
    .array(PlatformRecoveryNativeReceiptSchema)
    .max(20)
    .default([]),
  planReceipt: StoredPlatformRecoveryPlanReceiptSchema.nullable().default(null),
  planFingerprint: Hash.nullable().default(null),
  planApproval: PlatformRecoveryPlanApprovalSchema.nullable().default(null),
});
export type PlatformRecoveryIntent = z.infer<
  typeof PlatformRecoveryIntentSchema
>;
export const PlatformSettlementFingerprintsSchema = z
  .object({
    desired: Hash.optional(),
    prior: Hash.optional(),
    readonly: Hash.optional(),
    original: Hash.optional(),
    quiescent: Hash.optional(),
  })
  .strict();
export const CanceledPlatformPlanSchema = SavedPlanFieldsSchema.pick({
  planDigest: true,
  state: true,
}).extend({ fingerprint: Hash });
export function platformRecoveryContextSchema<Detail extends z.ZodType>(
  deployment: Detail,
) {
  return z.object({
    intent: PlatformRecoveryIntentSchema,
    deployment,
    expectedSettlements: PlatformSettlementFingerprintsSchema,
    canceledPlan: CanceledPlatformPlanSchema.optional(),
    failedApprovalPlan: CanceledPlatformPlanSchema.optional(),
    priorDeployment: deployment.nullable(),
    recoveryHistory: z.array(PlatformRecoveryIntentSchema).default([]),
  });
}
export const CompletePlatformRecoverySchema = z
  .object({
    expectedEnvironmentGeneration: Generation,
    snapshotFingerprint: Hash,
    observedAt: z.iso.datetime(),
    sourceWorkflow: z
      .object({
        workflowId: z.string().min(1),
        runId: z.uuid().optional(),
        status: z.enum([
          "COMPLETED",
          "FAILED",
          "CANCELED",
          "TERMINATED",
          "TIMED_OUT",
        ]),
      })
      .strict(),
    nativeJobs: z
      .array(
        TofuPlanReceiptSchema.shape.nativeJob.extend({
          status: z.enum(["Complete", "Failed", "Deleted"]),
          podsAbsent: z.boolean(),
        }),
      )
      .max(20),
    settlement: z.discriminatedUnion("state", [
      z
        .object({
          state: z.enum([
            "desired",
            "prior",
            "readonly",
            "original",
            "quiescent",
          ]),
          fingerprint: Hash,
        })
        .strict(),
      z
        .object({
          state: z.literal("canceledPlan"),
          fingerprint: Hash,
          observedTofuState: SavedPlanFieldsSchema.shape.state,
        })
        .strict(),
      z.strictObject({
        state: z.literal("failedApprovalPlan"),
        fingerprint: Hash,
        observedTofuState: SavedPlanFieldsSchema.shape.state,
        approvalWaitFailure: ApprovalWaitFailureSchema,
      }),
    ]),
    proofSummary: z.string().trim().min(20).max(4000),
  })
  .strict();
export type CompletePlatformRecovery = z.infer<
  typeof CompletePlatformRecoverySchema
>;
export const AdmitPlatformRecoveryApplySchema =
  CompletePlatformRecoverySchema.omit({
    settlement: true,
    proofSummary: true,
  }).extend({ planFingerprint: Hash.optional() });
export type AdmitPlatformRecoveryApply = z.infer<
  typeof AdmitPlatformRecoveryApplySchema
>;
export const FailPlatformRecoverySchema = z
  .object({ message: z.string().min(1).max(4000) })
  .strict();
