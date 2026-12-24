import type { woodpeckerAdmissionAvailable } from "#activities/renovate/publication.ts";

/**
 * Capacity decides whether to start work. Holding finished work for it would
 * discard a verified bundle, or forget a failure and repeat it.
 */
export const hasRoomToFinish: typeof woodpeckerAdmissionAvailable = () =>
  Promise.resolve(true);

export async function admissionHold(input: {
  preview: boolean;
  enabled: boolean;
  awaitingReceipt: boolean;
  candidates: number;
  hasRoom: typeof woodpeckerAdmissionAvailable;
}): Promise<string | undefined> {
  if (input.preview || input.candidates === 0) return;
  if (!input.enabled) return "Publishing is paused by the Temporal flag.";
  if (input.awaitingReceipt)
    return "Waiting for Woodpecker to acknowledge a previously submitted bundle.";
  return (await input.hasRoom()) ? undefined : "Woodpecker is at capacity.";
}
