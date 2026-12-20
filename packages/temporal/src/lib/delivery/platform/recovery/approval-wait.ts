import { Client, type Connection } from "@temporalio/client";
import { defaultPayloadConverter } from "@temporalio/common";
import { temporal } from "@temporalio/proto";
import { createHash } from "node:crypto";
import { z } from "zod";
import {
  deliveryWorkflowId,
  type PlatformRecoveryContext,
  type RecordPlatformRecoveryPlan,
} from "@shepherdjerred/delivery/contract";
import {
  canonicalJson,
  stepStageKey,
} from "@shepherdjerred/delivery/model-contract";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { modelRecipe } from "#lib/delivery/model/recipe.ts";

type History = temporal.api.history.v1.IHistory;
type HistoryEvent = temporal.api.history.v1.IHistoryEvent;
export type ApprovalWaitFailure = NonNullable<
  RecordPlatformRecoveryPlan["approvalWaitFailure"]
>;
const STEP_ACTIVITY = "runDeliveryModelPlatformStep";
const APPROVE = stepStageKey("step", "approve");
const APPLY = stepStageKey("step", "apply");
const STEP_INPUT = z.tuple([z.string(), z.string()]);
const WAITING = z.strictObject({ waiting: z.literal(true) });

export function requireFailedApprovalPlan(context: PlatformRecoveryContext) {
  const { deployment: detail, failedApprovalPlan, intent } = context;
  const recipe = modelRecipe(detail);
  if (
    failedApprovalPlan === undefined ||
    context.canceledPlan !== undefined ||
    intent.executionSource === undefined ||
    intent.status !== "pending" ||
    recipe?.kind !== "tofu" ||
    recipe.stack !== "discord" ||
    detail.deployment.platformSnapshot !== null ||
    detail.deployment.status !== "failed" ||
    !detail.stages.some(
      (stage) => stage.key === APPROVE && stage.status === "running",
    ) ||
    detail.stages.some((stage) => stage.key === APPLY) ||
    [intent, ...context.recoveryHistory].some(
      (entry) =>
        entry.planApproval !== null ||
        entry.nativeReceipts.some((job) => job.action === "apply"),
    )
  )
    throw new Error(
      "Failed approval-wait inspection cannot exclude apply authority",
    );
  return {
    ...failedApprovalPlan,
    deploymentId: detail.deployment.id,
    runId: z.uuid().parse(detail.deployment.workflowRunId),
    executionSource: intent.executionSource,
  };
}

function requireHistoryStart(
  first: HistoryEvent | undefined,
  deploymentId: string,
  runId: string,
) {
  const started = first?.workflowExecutionStartedEventAttributes;
  const inputs = started?.input?.payloads ?? [];
  const firstInput = inputs[0];
  if (started == null || firstInput === undefined || inputs.length !== 1)
    throw new Error("Native Workflow lacks its exact approval wait input");
  if (
    started.originalExecutionRunId !== runId ||
    started.workflowType?.name !== "deliveryDeploymentWorkflow" ||
    started.taskQueue?.name !== TASK_QUEUES.DELIVERY_WORKFLOWS ||
    !z
      .strictObject({ deploymentId: z.literal(deploymentId) })
      .safeParse(defaultPayloadConverter.fromPayload(firstInput)).success
  )
    throw new Error(
      "Native Workflow did not start with its exact approval wait input",
    );
}

function requireClosingFailure(closed: HistoryEvent | undefined) {
  const failure = closed?.workflowExecutionFailedEventAttributes?.failure;
  const activity = failure?.activityFailureInfo;
  if (failure == null || activity == null || closed?.eventId == null)
    throw new Error("Native Workflow did not close on its exact approval wait");
  const scheduledEventId = activity.scheduledEventId?.toString();
  const startedEventId = activity.startedEventId?.toString();
  if (
    scheduledEventId === undefined ||
    startedEventId === undefined ||
    activity.activityType?.name !== STEP_ACTIVITY
  )
    throw new Error("Native Workflow did not close on its exact approval wait");
  return {
    closedEventId: closed.eventId.toString(),
    scheduledEventId,
    startedEventId,
    activityId: z.string().min(1).parse(activity.activityId),
    message: z.string().parse(failure.cause?.message),
  };
}

function findEvent(events: HistoryEvent[], id: string) {
  return events.find((event) => event.eventId?.toString() === id);
}

function requireFailedAttempt(
  events: HistoryEvent[],
  close: ReturnType<typeof requireClosingFailure>,
) {
  const { scheduledEventId, startedEventId, activityId, message } = close;
  const scheduled = events.find(
    (event) => event.eventId?.toString() === scheduledEventId,
  )?.activityTaskScheduledEventAttributes;
  const attempted = findEvent(
    events,
    startedEventId,
  )?.activityTaskStartedEventAttributes;
  const failed = events.find((event) => {
    const attrs = event.activityTaskFailedEventAttributes;
    return (
      attrs?.scheduledEventId?.toString() === scheduledEventId &&
      attrs.startedEventId?.toString() === startedEventId
    );
  });
  if (
    failed?.eventId == null ||
    scheduled?.activityType?.name !== STEP_ACTIVITY ||
    scheduled.activityId !== activityId ||
    attempted?.scheduledEventId?.toString() !== scheduledEventId ||
    failed.activityTaskFailedEventAttributes?.failure?.message !== message
  )
    throw new Error("Approval wait failure does not match its native Activity");
  return failed.eventId.toString();
}

function workflowApprovalEvents(
  events: HistoryEvent[],
  deploymentId: string,
  activityId: string,
) {
  const approvalEvents = new Set<string>();
  for (const {
    eventId,
    activityTaskScheduledEventAttributes: step,
  } of events) {
    if (step?.activityType?.name !== STEP_ACTIVITY) continue;
    const [id, key] = STEP_INPUT.parse(
      step.input?.payloads?.map((payload) =>
        defaultPayloadConverter.fromPayload(payload),
      ),
    );
    if (eventId == null || id !== deploymentId || key === APPLY)
      throw new Error(
        "Native Workflow history includes possible apply activity",
      );
    if (key !== APPROVE && step.activityId === activityId)
      throw new Error("Native Workflow failure was outside its approval wait");
    if (key === APPROVE) approvalEvents.add(eventId.toString());
  }
  return approvalEvents;
}

function requireWaitingResults(events: HistoryEvent[], approvals: Set<string>) {
  for (const { activityTaskCompletedEventAttributes: result } of events) {
    const scheduledId = result?.scheduledEventId?.toString();
    if (scheduledId === undefined || !approvals.has(scheduledId)) continue;
    const payloads = result?.result?.payloads ?? [];
    const payload = payloads[0];
    if (
      payload === undefined ||
      payloads.length !== 1 ||
      !WAITING.safeParse(defaultPayloadConverter.fromPayload(payload)).success
    )
      throw new Error("Native approval Activity completed outside its wait");
  }
}

function historyFingerprint(history: History): string {
  // Temporal can return protobuf maps in a different order on each read.
  // Keep every decoded field, with lossless long and byte representations.
  const schema = temporal.api.history.v1.History;
  const fullHistory = schema.toObject(schema.create(history), {
    longs: String,
    bytes: String,
    json: true,
    oneofs: true,
  });
  return createHash("sha256").update(canonicalJson(fullHistory)).digest("hex");
}

/** The closing failure must own the precise approval Activity and failed attempt. */
export function proveApprovalWaitHistory(
  history: History,
  deploymentId: string,
  runId: string,
): ApprovalWaitFailure {
  const events = history.events ?? [];
  requireHistoryStart(events[0], deploymentId, runId);
  const close = requireClosingFailure(events.at(-1));
  const failedEventId = requireFailedAttempt(events, close);
  requireWaitingResults(
    events,
    workflowApprovalEvents(events, deploymentId, close.activityId),
  );
  const prefix = `Delivery API deployments/${encodeURIComponent(deploymentId)} returned HTTP 500 INTERNAL: Delivery request failed (request `;
  if (!close.message.startsWith(prefix) || !close.message.endsWith(")"))
    throw new Error(
      "Approval wait failure lacks its exact Delivery API refusal",
    );
  const requestId = z.uuid().parse(close.message.slice(prefix.length, -1));
  return {
    workflowId: deliveryWorkflowId(deploymentId),
    runId,
    historySha256: historyFingerprint(history),
    scheduledEventId: close.scheduledEventId,
    failedEventId,
    closedEventId: close.closedEventId,
    requestId,
  };
}

export async function readApprovalWaitFailure(
  connection: Connection,
  deploymentId: string,
  runId: string,
): Promise<ApprovalWaitFailure> {
  const handle = new Client({
    connection,
    namespace: "prod",
  }).workflow.getHandle(deliveryWorkflowId(deploymentId), runId);
  const observed = await handle.describe();
  if (
    observed.runId !== runId ||
    observed.type !== "deliveryDeploymentWorkflow" ||
    observed.status.name !== "FAILED"
  )
    throw new Error("Exact approval-wait Workflow is not closed and failed");
  return proveApprovalWaitHistory(
    await handle.fetchHistory(),
    deploymentId,
    runId,
  );
}
