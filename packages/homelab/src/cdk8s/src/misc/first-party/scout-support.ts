import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

const credentials = {
  beta: {
    web: "wlhr2lyvxxkgc24cemwe7wboca",
    discord: "27fhi7vkqfndpupoy3u6ygmsbe",
    delivery: "di5bjjj5zxmxeunicel6aof2qe",
  },
  prod: {
    web: "abxrefg3zz3vdob5l5qrbdd3zm",
    discord: "loobgaa7adoprjnlbffet4jwdi",
    delivery: "5dxi7wqc3mlnzzopcf7ou5m5iy",
  },
} as const;

/** Match the credential on the Scout workload and the Support receiver. */
export function scoutSupportToken(
  chart: Chart,
  stage: keyof typeof credentials,
  role: keyof (typeof credentials)["prod"],
): EnvValue {
  const name =
    role === "delivery"
      ? `scout-support-delivery-${stage}`
      : `scout-support-intake-${stage}-${role}`;
  const item = onePasswordSecret(chart, name, credentials[stage][role]);
  return EnvValue.fromSecretValue({
    secret: Secret.fromSecretName(chart, `${name}-secret`, item.name),
    key: "password",
  });
}

export function scoutSupportReceiverEnvironment(chart: Chart) {
  return {
    SUPPORT_SCOUT_WEB_BETA_TOKEN: scoutSupportToken(chart, "beta", "web"),
    SUPPORT_SCOUT_WEB_PROD_TOKEN: scoutSupportToken(chart, "prod", "web"),
    SUPPORT_SCOUT_DISCORD_BETA_TOKEN: scoutSupportToken(
      chart,
      "beta",
      "discord",
    ),
    SUPPORT_SCOUT_DISCORD_PROD_TOKEN: scoutSupportToken(
      chart,
      "prod",
      "discord",
    ),
    SUPPORT_SCOUT_DELIVERY_BETA_TOKEN: scoutSupportToken(
      chart,
      "beta",
      "delivery",
    ),
    SUPPORT_SCOUT_DELIVERY_PROD_TOKEN: scoutSupportToken(
      chart,
      "prod",
      "delivery",
    ),
  };
}
