import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

import {
  MERGE_RELEASE,
  type MergeRelease,
} from "@shepherdjerred/ops-model/merge-release.ts";
export const MERGE_COMPONENT = "merge-worker";

export function mergeComponents(
  release: MergeRelease = MERGE_RELEASE,
): string[] {
  return release.stage === "prepared" ? [] : [MERGE_COMPONENT];
}

export function mergeWorkerAuth(
  chart: Chart,
  release: Exclude<MergeRelease, { stage: "prepared" }>,
) {
  const item = onePasswordSecret(chart, "merge-auth-1p", release.authItem, {
    name: "merge-auth",
  });
  const secret = Secret.fromSecretName(chart, "merge-auth-secret", item.name);
  return {
    MERGE_WORKER_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "MERGE_WORKER_TOKEN",
    }),
  };
}
