import { ApplicationFailure } from "@temporalio/activity";
import { RENOVATE_VERIFICATION_MAX_REQUEST_BYTES } from "homelab/src/renovate-verification-policy.ts";
import { proposeRenovateBundle, type RenovateBundleInput } from "./bundle.ts";

export const renovateProposalActivities = {
  async proposeRenovateBundle(
    input: RenovateBundleInput & { includePatch?: true },
  ) {
    const { bundle, result } = await proposeRenovateBundle(input);
    if (bundle === undefined)
      return { outcome: "no-proposal" as const, result };
    const diffBytes = Buffer.byteLength(bundle.patch);
    if (
      input.includePatch === true &&
      diffBytes > RENOVATE_VERIFICATION_MAX_REQUEST_BYTES
    )
      throw ApplicationFailure.nonRetryable(
        "The proposed patch exceeds the native verifier request limit.",
      );
    return {
      outcome: "prepared" as const,
      result,
      patch: input.includePatch === true ? bundle.patch : undefined,
      baseSha: bundle.baseSha,
      changedFiles: bundle.changedFiles,
      diffSha256: bundle.diffSha256,
      diffBytes,
      pins: bundle.demo,
    };
  },
};
