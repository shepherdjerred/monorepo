import {
  MERGE_RELEASE,
  mergeProducerSecretName,
  type MERGE_CI_PRODUCERS,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
import { mergeProducerTokenName } from "@shepherdjerred/ops-model/merge.ts";
import { grant } from "#src/pipeline/lanes/tofu.ts";

export function mergeProducerGrants(
  producer: keyof typeof MERGE_CI_PRODUCERS,
  release: MergeRelease = MERGE_RELEASE,
) {
  return release.stage === "prepared"
    ? []
    : [
        grant(
          mergeProducerSecretName(producer),
          mergeProducerTokenName(producer),
        ),
      ];
}
