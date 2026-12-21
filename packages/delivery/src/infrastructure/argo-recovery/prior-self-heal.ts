import { z } from "zod";
import { DeliveryError } from "#domain/error.ts";
import type { DeploymentDetail } from "#shared/contract.ts";
import { deliveryOperationId } from "#shared/operation-id.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import type { RecipeDefinition } from "#shared/model/recipe-contract.ts";
import { matchesAcceptedHistorySource } from "./forum-source.ts";

type KubernetesRecipe = Extract<
  RecipeDefinition,
  { kind: "kubernetes-application" }
>;

const SelfHealSyncResultSchema = z.object({
  status: z.object({
    operationState: z.object({
      syncResult: z.object({
        source: z.record(z.string(), z.unknown()),
      }),
    }),
  }),
});

export type PriorOperationApplication = {
  metadata: { uid?: string | undefined };
  status: {
    operationState: {
      phase: string;
      finishedAt?: string | undefined;
      operation: {
        info: { name: string; value: string }[];
        initiatedBy?:
          | { automated?: boolean | undefined; username?: string | undefined }
          | null
          | undefined;
      };
    };
  };
};

export type PriorOperationTarget = {
  application: string;
  applySafetyStage: string | null;
  recipe?: KubernetesRecipe | undefined;
};

/**
 * Proves an ArgoCD automated self-heal operation (`initiatedBy.automated: true`,
 * no Delivery `operation.info` tags) only reasserted the exact previously
 * accepted selection before this deployment's pre-sync/sync stage began.
 * Returns the Application's native Kubernetes UID as the verifiable operation
 * identity, or fails closed.
 */
function verifyPriorAutomatedSelfHeal(input: {
  raw: unknown;
  current: PriorOperationApplication;
  latest: { id: number; source: Record<string, unknown> };
  detail: DeploymentDetail;
  target: PriorOperationTarget;
  beforeIso: string | null;
}): { priorRequestId: string; identity: string } {
  const opState = input.current.status.operationState;
  const initiatedBy = opState.operation.initiatedBy;
  const refuse = (why: string) =>
    new DeliveryError(
      "CONFLICT",
      `Application ${input.target.application} has no unique prior operation identity (${why}); keep target ownership`,
    );
  if (initiatedBy?.automated !== true || initiatedBy.username !== undefined)
    throw refuse("last operation was not an automated self-heal");
  if (opState.phase !== "Succeeded" || opState.finishedAt === undefined)
    throw refuse("last automated self-heal did not succeed");
  if (
    input.beforeIso === null ||
    !(Date.parse(opState.finishedAt) < Date.parse(input.beforeIso))
  )
    throw refuse(
      "last automated self-heal did not finish before this deployment started",
    );
  const uid = z.uuid().safeParse(input.current.metadata.uid);
  if (!uid.success) throw refuse("Application metadata.uid is not a UUID");
  if (input.target.recipe === undefined) throw refuse("no model recipe");
  const synced = SelfHealSyncResultSchema.safeParse(input.raw);
  if (!synced.success)
    throw refuse("last automated self-heal lacks syncResult.source");
  if (
    fingerprint(synced.data.status.operationState.syncResult.source) !==
    fingerprint(input.latest.source)
  )
    throw refuse(
      `last automated self-heal did not sync history ${String(input.latest.id)}`,
    );
  if (
    !matchesAcceptedHistorySource(
      input.target.recipe,
      input.detail,
      input.latest.source,
    )
  )
    throw refuse(
      `history ${String(input.latest.id)} is not the previous accepted selection`,
    );
  return {
    priorRequestId: `argocd-automated-self-heal/history-${String(input.latest.id)}`,
    identity: uid.data,
  };
}

export function requirePriorOperation(input: {
  raw: unknown;
  current: PriorOperationApplication;
  latest: { id: number; source: Record<string, unknown> };
  detail: DeploymentDetail;
  target: PriorOperationTarget;
  beforeIso: string | null;
}): { priorRequestId: string; identity: string } {
  const { current, detail, target } = input;
  const opState = current.status.operationState;
  const info = opState.operation.info;
  const requests = info.filter(
    (entry) => entry.name === "ci.sjer.red/request-id",
  );
  const identities = info.filter(
    (entry) => entry.name === "ci.sjer.red/operation-id",
  );
  if (
    requests.length === 0 &&
    identities.length === 0 &&
    opState.operation.initiatedBy?.automated === true
  )
    return verifyPriorAutomatedSelfHeal(input);
  const priorRequestId = requests[0]?.value;
  const identity = identities[0]?.value;
  if (
    priorRequestId === undefined ||
    identity === undefined ||
    requests.length !== 1 ||
    identities.length !== 1
  )
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} has no unique prior operation identity; keep target ownership`,
    );
  const ownRequestId = deliveryOperationId(detail.deployment.id);
  const applySafetyId = detail.stages.find(
    (stage) => stage.key === target.applySafetyStage,
  )?.operationId;
  if (priorRequestId === ownRequestId || priorRequestId === applySafetyId)
    throw new DeliveryError(
      "CONFLICT",
      `Application ${target.application} carries this deployment's request without a recorded sync step; keep target ownership`,
    );
  return { priorRequestId, identity };
}
