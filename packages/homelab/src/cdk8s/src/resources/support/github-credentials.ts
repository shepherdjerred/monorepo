import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

/** Enable after the bridge tokens and dedicated GitHub App are provisioned. */
export const SUPPORT_GITHUB_ACTIVE = false;
export const SUPPORT_GITHUB_WORKER_COMPONENT = "support-github-worker";

const bridgeItems = {
  SUPPORT_GITHUB_INGEST_TOKEN: "support-github-ingest",
  SUPPORT_GITHUB_DELIVERY_TOKEN: "support-github-delivery",
} as const;

export function supportGitHubBridgeCredentials(
  chart: Chart,
  keys: (keyof typeof bridgeItems)[],
): Record<string, EnvValue> {
  return Object.fromEntries(
    keys.map((key) => {
      const name = bridgeItems[key];
      const item = onePasswordSecret(chart, name, name);
      const secret = Secret.fromSecretName(chart, `${name}-secret`, item.name);
      return [key, EnvValue.fromSecretValue({ secret, key: "password" })];
    }),
  );
}

export function supportGitHubAppCredentials(
  chart: Chart,
): Record<string, EnvValue> {
  const item = onePasswordSecret(
    chart,
    "support-github-app",
    "support-github-app",
  );
  const secret = Secret.fromSecretName(
    chart,
    "support-github-app-secret",
    item.name,
  );
  return {
    SUPPORT_GITHUB_APP_ID: EnvValue.fromSecretValue({ secret, key: "app-id" }),
    SUPPORT_GITHUB_APP_INSTALLATION_ID: EnvValue.fromSecretValue({
      secret,
      key: "installation-id",
    }),
    SUPPORT_GITHUB_APP_PRIVATE_KEY: EnvValue.fromSecretValue({
      secret,
      key: "private-key",
    }),
  };
}
