import type { woodpeckerAdmissionAvailable } from "#activities/renovate/publication.ts";

/** This many failed PRs suggest a broken gate, which would fail the next one too. */
const MAX_FAILED_PULL_REQUESTS = 3;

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
  /** Empty when finishing verified work, which failed PRs must not hold. */
  failedPullRequests: ReadonlySet<number>;
  hasRoom: typeof woodpeckerAdmissionAvailable;
}): Promise<string | undefined> {
  if (input.preview || input.candidates === 0) return;
  if (!input.enabled) return "Publishing is paused by the Temporal flag.";
  if (input.failedPullRequests.size >= MAX_FAILED_PULL_REQUESTS) {
    const numbers = [...input.failedPullRequests]
      .sort((left, right) => left - right)
      .map((number) => `#${String(number)}`);
    return `New bundles are paused because ${String(numbers.length)} Renovate PRs failed: ${numbers.join(", ")}. A person must fix, merge or close them.`;
  }
  if (input.awaitingReceipt)
    return "Waiting for Woodpecker to acknowledge a previously submitted bundle.";
  return (await input.hasRoom()) ? undefined : "Woodpecker is at capacity.";
}
