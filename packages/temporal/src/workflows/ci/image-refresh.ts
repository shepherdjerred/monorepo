import {
  ApplicationFailure,
  CancellationScope,
  CancelledFailure,
  continueAsNew,
  executeChild,
  proxyActivities,
  sleep,
  upsertMemo,
  uuid4,
  workflowInfo,
} from "@temporalio/workflow";
import type { ImageRefreshCiActivities } from "#activities/maintenance/image-refresh.ts";
import type { ImageRefreshDeliveryActivities } from "#activities/delivery/image-refresh/client.ts";
import type { ImageRefreshJobActivities } from "#activities/delivery/image-refresh/job.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { MAX_DELIVERY_WAITS, refusedAs } from "./image-refresh-refusal.ts";

const sourceReads = proxyActivities<ImageRefreshCiActivities>({
  taskQueue: TASK_QUEUES.REPO_AUTOMATION,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});
const delivery = proxyActivities<ImageRefreshDeliveryActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});
const jobs = proxyActivities<ImageRefreshJobActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 3, initialInterval: "10 seconds" },
});
const create = proxyActivities<ImageRefreshJobActivities>({
  taskQueue: TASK_QUEUES.DELIVERY,
  startToCloseTimeout: "2 minutes",
  retry: { maximumAttempts: 1 },
});

type Receipt = Awaited<
  ReturnType<ImageRefreshJobActivities["createImageRefreshJob"]>
>;
type Intent = NonNullable<
  Awaited<
    ReturnType<ImageRefreshDeliveryActivities["getActiveImageRefreshIntent"]>
  >
>;
type RecordObservation = (observation: string) => void;
type RunControl = {
  record: RecordObservation;
  canceled: () => boolean;
  serviceId: string;
};
type JobContext = RunControl & { sourceRevision: string };

async function fenceUnbound(
  id: string,
  receipt: Receipt | null,
): Promise<void> {
  const intent = await delivery.getImageRefreshIntent(id);
  if (intent.state !== "requested" || intent.jobUid !== null)
    throw ApplicationFailure.nonRetryable(
      `Image refresh ${id} is no longer unbound; retain ownership`,
    );
  if (receipt !== null)
    await jobs.assertUnqueuedImageRefreshJob({ id, uid: receipt.uid });
  // Delivery atomically fences bind and attestation. A delayed create can only
  // produce an unqueued, suspended Job for this permanently canceled intent.
  await delivery.cancelImageRefreshIntent(id);
}

function boundReceipt(active: Intent, id: string): Receipt {
  const { state, jobNamespace, jobName, jobUid, specFingerprint } = active;
  if (
    state !== "bound" ||
    jobNamespace === null ||
    jobName === null ||
    jobUid === null ||
    specFingerprint === null
  )
    throw ApplicationFailure.nonRetryable(
      `Active image refresh ${id} is not a bound Job; retain ownership for reconciliation`,
    );
  return {
    namespace: jobNamespace,
    name: jobName,
    uid: jobUid,
    specFingerprint,
    requestId: id,
  };
}

async function restartAfterSupersession(
  { record, canceled, serviceId }: RunControl,
  message: string,
  rejectedSource?: string,
): Promise<never> {
  if (canceled())
    throw new CancelledFailure("Image refresh reconciled after cancellation");
  record(message);
  return await continueAsNew<typeof runImageRefreshServiceWorkflow>(
    serviceId,
    rejectedSource,
  );
}

async function createJobOnce(
  id: string,
  record: RecordObservation,
): Promise<Receipt> {
  try {
    return await create.createImageRefreshJob(id);
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    record(
      `Job creation outcome uncertain; checking the deterministic Job for ${id}`,
    );
    const found = await jobs.readImageRefreshJob(id);
    if (found === null) {
      await fenceUnbound(id, null);
      throw ApplicationFailure.nonRetryable(
        `Image refresh Job creation ${id} was fenced after failed readback: ${reason}`,
      );
    }
    return found;
  }
}

async function bindJob(
  id: string,
  receipt: Receipt,
  { record, canceled, sourceRevision, serviceId }: JobContext,
): Promise<void> {
  try {
    await delivery.bindImageRefreshIntent({
      id,
      namespace: receipt.namespace,
      name: receipt.name,
      uid: receipt.uid,
      specFingerprint: receipt.specFingerprint,
    });
  } catch (error) {
    const observed = await delivery.getImageRefreshIntent(id);
    if (
      observed.state === "bound" &&
      observed.jobUid === receipt.uid &&
      observed.jobName === receipt.name &&
      observed.jobNamespace === receipt.namespace &&
      observed.specFingerprint === receipt.specFingerprint
    )
      return;
    if (observed.state !== "requested" || observed.jobUid !== null) throw error;
    await jobs.assertUnqueuedImageRefreshJob({ id, uid: receipt.uid });
    await delivery.cancelImageRefreshIntent(id);
    if (refusedAs(error, "SOURCE_SUPERSEDED"))
      return await restartAfterSupersession(
        { record, canceled, serviceId },
        "Source advanced before Job binding; waiting for verified main",
        sourceRevision,
      );
    throw error;
  }
}

/**
 * Delivery refuses an intent with `PAUSED` while evidence it needs, such as a
 * GitHub or CI response, is unavailable. The refusal happens before anything is
 * stored and the request ID makes the call idempotent, so repeat it unchanged.
 */
async function createIntent(
  request: Parameters<
    ImageRefreshDeliveryActivities["createImageRefreshIntent"]
  >[0],
  { record, canceled }: RunControl,
): Promise<Intent> {
  for (let retries = 0; ; retries++) {
    try {
      return await delivery.createImageRefreshIntent(request);
    } catch (error) {
      if (!refusedAs(error, "PAUSED") || retries >= MAX_DELIVERY_WAITS)
        throw error;
    }
    record("Waiting for Delivery to accept the selected image refresh source");
    await sleep("10 minutes");
    if (canceled())
      throw new CancelledFailure("Image refresh canceled before its intent");
  }
}

async function newJob(
  id: string,
  source: NonNullable<
    Awaited<ReturnType<ImageRefreshCiActivities["selectImageRefreshSource"]>>
  >,
  control: RunControl,
  policyWaits: number,
): Promise<Receipt> {
  const { record, canceled, serviceId } = control;
  let intent: Intent;
  try {
    intent = await createIntent(
      { requestId: id, serviceId, ...source },
      control,
    );
  } catch (error) {
    // Delivery may roll out a policy newer than this source, so reselect it.
    if (
      refusedAs(error, "POLICY_MISMATCH") &&
      policyWaits < MAX_DELIVERY_WAITS
    ) {
      if (canceled())
        throw new CancelledFailure("Image refresh canceled before its intent");
      return await continueAsNew<typeof runImageRefreshServiceWorkflow>(
        serviceId,
        undefined,
        policyWaits + 1,
      );
    }
    if (!refusedAs(error, "SOURCE_SUPERSEDED")) throw error;
    return await restartAfterSupersession(
      control,
      "Source advanced before intent creation; waiting for verified main",
      source.sourceRevision,
    );
  }
  if (intent.state !== "requested" || intent.jobUid !== null)
    throw ApplicationFailure.nonRetryable(
      "New image refresh intent is not unbound",
    );
  const receipt = await createJobOnce(id, record);
  await bindJob(id, receipt, {
    ...control,
    sourceRevision: source.sourceRevision,
  });
  return receipt;
}

async function observeJob(
  id: string,
  receipt: Receipt,
  { record, canceled }: RunControl,
): Promise<"succeeded" | "blocked"> {
  if ((await jobs.admitImageRefreshJob(id)) === null) {
    if (canceled())
      throw new CancelledFailure("Image refresh reconciled after cancellation");
    return "blocked";
  }
  record(
    `Watching image refresh Job ${receipt.namespace}/${receipt.name} (${receipt.uid})`,
  );
  let status = await jobs.describeImageRefreshJob(id);
  while (status === "running") {
    await sleep("2 minutes");
    status = await jobs.describeImageRefreshJob(id);
  }
  const settled = await delivery.settleImageRefreshIntent(id);
  if (canceled())
    throw new CancelledFailure("Image refresh reconciled after cancellation");
  if (settled.state === "superseded") return "blocked";
  if (status !== "complete" || settled.state !== "succeeded") return "blocked";
  record(`Image refresh Job ${receipt.namespace}/${receipt.name} qualified`);
  return "succeeded";
}

async function waitForSource(
  record: RecordObservation,
  rejectedSource?: string,
) {
  let readiness = await delivery.imageRefreshReadiness();
  while (!readiness.ready) {
    record("Waiting for Delivery image refresh prerequisites");
    await sleep("10 minutes");
    readiness = await delivery.imageRefreshReadiness();
  }
  let source = await sourceReads.selectImageRefreshSource(
    readiness.sourcePolicy,
  );
  if (source?.sourceRevision === rejectedSource) source = null;
  for (let attempts = 0; source === null && attempts < 24; attempts++) {
    record("Waiting for a verified main push under Delivery's source policy");
    await sleep("10 minutes");
    readiness = await delivery.imageRefreshReadiness();
    if (readiness.ready)
      source = await sourceReads.selectImageRefreshSource(
        readiness.sourcePolicy,
      );
    if (source?.sourceRevision === rejectedSource) source = null;
  }
  if (source === null)
    throw ApplicationFailure.nonRetryable(
      "No verified main source is available for image refresh",
    );
  return source;
}

/** One occurrence owns one persisted intent and at most one native Job. */
export async function runImageRefreshServiceWorkflow(
  serviceId: string,
  rejectedSource?: string,
  policyWaits = 0,
): Promise<"succeeded" | "blocked"> {
  // Before the non-cancellable scope: nothing is owned while waiting.
  if (policyWaits > 0) {
    recordFleet("Waiting for Delivery to roll out the reviewed image policy");
    await sleep("10 minutes");
  }
  const active = await delivery.getActiveImageRefreshIntent();
  if (active !== null && active.serviceId !== serviceId)
    throw ApplicationFailure.nonRetryable(
      `Active image refresh belongs to ${active.serviceId}, not ${serviceId}`,
    );
  const id = active?.id ?? uuid4();
  const record = (observation: string) => {
    upsertMemo({ imageRefresh: { id, observation } });
  };
  const source =
    active === null ? await waitForSource(record, rejectedSource) : null;
  // Once intent creation may have reached Delivery, keep observing the exact
  // owned Job through settlement even if the caller cancels the workflow.
  // Cancellation must never abandon an active publisher and release ownership.
  let cancellationRequested = false;
  const cancellation = CancellationScope.current().cancelRequested;
  void (async () => {
    try {
      await cancellation;
    } catch {
      cancellationRequested = true;
    }
  })();
  return await CancellationScope.nonCancellable(async () => {
    let receipt: Receipt;
    if (active === null) {
      if (source === null)
        throw ApplicationFailure.nonRetryable(
          "Image refresh source was not selected",
        );
      const canceled = () => cancellationRequested;
      const control = { record, canceled, serviceId };
      receipt = await newJob(id, source, control, policyWaits);
    } else {
      if (active.state === "requested" && active.jobUid === null) {
        const found = await jobs.readImageRefreshJob(id);
        await fenceUnbound(id, found);
        return await restartAfterSupersession(
          { record, canceled: () => cancellationRequested, serviceId },
          "Recovered and fenced an unbound image refresh intent",
        );
      }
      receipt = boundReceipt(active, id);
      record(`Resuming observation of bound image refresh Job ${receipt.name}`);
    }
    return await observeJob(id, receipt, {
      record,
      canceled: () => cancellationRequested,
      serviceId,
    });
  });
}

function recordFleet(observation: string) {
  upsertMemo({ imageRefresh: { observation } });
}

/** Explicit operator recovery uses the same Delivery identity that owns the intent. */
export async function recoverTerminalImageRefreshWorkflow(
  intentId: string,
): Promise<void> {
  await delivery.recoverTerminalImageRefreshIntent(intentId);
}

async function listServices(): Promise<string[]> {
  for (let waits = 0; ; waits++) {
    const source = await waitForSource(recordFleet);
    try {
      return await delivery.listImageRefreshServices(source.sourceRevision);
    } catch (error) {
      if (!refusedAs(error, "POLICY_MISMATCH") || waits >= MAX_DELIVERY_WAITS)
        throw error;
      recordFleet("Waiting for Delivery to roll out the reviewed image policy");
      await sleep("10 minutes");
    }
  }
}

/** Process each service independently while Delivery enforces global single-flight. */
export async function runImageRefreshWorkflow(): Promise<void> {
  const active = await delivery.getActiveImageRefreshIntent();
  const blocked = new Set<string>();
  let index = 0;
  const refresh = async (serviceId: string, action: string) => {
    recordFleet(
      `${action} ${serviceId}; blocked: ${[...blocked].join(", ") || "none"}`,
    );
    const result = await executeChild(runImageRefreshServiceWorkflow, {
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: `${workflowInfo().workflowId}/service/${index.toString()}`,
      args: [serviceId],
    });
    index++;
    if (result === "blocked") blocked.add(serviceId);
    else blocked.delete(serviceId);
  };
  if (active !== null)
    await refresh(active.serviceId, "Reconciling active service");
  const services = await listServices();
  for (const serviceId of services) {
    if (serviceId !== active?.serviceId) await refresh(serviceId, "Refreshing");
  }
  // A fleet runs for hours, so a Delivery rollout or a brief outage can block
  // one service. Each gets one more intent, frozen from the current source.
  for (const serviceId of services.filter((id) => blocked.has(id)))
    await refresh(serviceId, "Retrying");
  if (blocked.size > 0)
    throw ApplicationFailure.nonRetryable(
      `Image refresh blocked for services: ${[...blocked].join(", ")}`,
    );
}
