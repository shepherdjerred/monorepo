import { proposeRenovateBundle, type RenovateBundleInput } from "./bundle.ts";

export const renovateProposalActivities = {
  async proposeRenovateBundle(input: RenovateBundleInput) {
    const { bundle, result } = await proposeRenovateBundle(input);
    if (bundle === undefined)
      return { outcome: "no-proposal" as const, result };
    return {
      outcome: "prepared" as const,
      result,
      baseSha: bundle.baseSha,
      changedFiles: bundle.changedFiles,
      diffSha256: bundle.diffSha256,
      diffBytes: Buffer.byteLength(bundle.patch),
      pins: bundle.demo,
    };
  },
};
