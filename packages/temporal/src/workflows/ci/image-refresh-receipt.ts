import { ApplicationFailure } from "@temporalio/workflow";
import type { ImageRefreshDeliveryActivities } from "#activities/delivery/image-refresh/client.ts";
import type { ImageRefreshJobActivities } from "#activities/delivery/image-refresh/job.ts";

export type Receipt = Awaited<
  ReturnType<ImageRefreshJobActivities["createImageRefreshJob"]>
>;
export type Intent = NonNullable<
  Awaited<
    ReturnType<ImageRefreshDeliveryActivities["getActiveImageRefreshIntent"]>
  >
>;

/** The native Job an active intent already owns. */
export function boundReceipt(active: Intent, id: string): Receipt {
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
