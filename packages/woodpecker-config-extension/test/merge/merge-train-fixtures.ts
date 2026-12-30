import { MERGE_RELEASE } from "@shepherdjerred/ops-model/merge-release.ts";

export const MERGE_BOT =
  MERGE_RELEASE.stage === "prepared"
    ? "shepherdjerred-merge[bot]"
    : MERGE_RELEASE.appLogin;

export const BASE_SHA = "a".repeat(40);
export const TRAIN_SHA = "f".repeat(40);
export const PR1_SHA = "1".repeat(40);
export const PR2_SHA = "2".repeat(40);

export const RELEASE_ONLY_SECRETS = [
  "DOCKERHUB_USERNAME",
  "DOCKERHUB_PUBLISH_TOKEN",
  "DOCKERHUB_READ_CONFIG_JSON",
  "NPM_TOKEN",
  "CHARTMUSEUM_USERNAME",
  "CHARTMUSEUM_PASSWORD",
  "DELIVERY_ARCHIVE_PUBLISHER_ACCESS_KEY_ID",
  "DELIVERY_ARCHIVE_PUBLISHER_SECRET_ACCESS_KEY",
  "SEAWEEDFS_SITES_ACCESS_KEY_ID",
  "ARGOCD_AUTH_TOKEN",
] as const;

export function workflowData(
  configs: readonly { readonly name: string; readonly data: string }[],
  key: string,
): string | undefined {
  return configs.find((item) => item.name === `.woodpecker/${key}.yaml`)?.data;
}
