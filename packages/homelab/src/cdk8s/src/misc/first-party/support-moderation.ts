import type { Chart } from "cdk8s";
import { EnvValue, Secret } from "cdk8s-plus-31";
import { defineEndpoint } from "./endpoint.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { nsPeer } from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

const scoutImageStages = ["beta", "prod"] as const;
type Stage = (typeof scoutImageStages)[number];

export function scoutSupportImageEndpoint(stage: Stage) {
  return defineEndpoint({
    namespace: `scout-${stage}`,
    service: `scout-service-${stage}`,
    app: "scout-backend",
    port: 3000,
    portName: "http",
  });
}

export function moderationWorkerPeer() {
  return {
    ...nsPeer("temporal"),
    podSelector: { matchLabels: { component: "infra-worker" } },
  };
}

export function scoutImageReaderEgress() {
  return scoutImageStages.map((stage) => {
    const endpoint = scoutSupportImageEndpoint(stage);
    return { to: [endpoint.peer()], ports: [endpoint.tcp()] };
  });
}

function credential(
  chart: Chart,
  name: string,
  itemId: string,
  key = "password",
) {
  const item = onePasswordSecret(chart, name, itemId);
  return EnvValue.fromSecretValue({
    secret: Secret.fromSecretName(chart, `${name}-secret`, item.name),
    key,
  });
}

export function scoutSupportImageToken(chart: Chart, stage: Stage) {
  const itemIds = {
    beta: "d5alx76r73dgsm2tjulz2ukhte",
    prod: "5ps57ic4bluduaahr7tyervtqe",
  };
  return credential(chart, `support-scout-image-${stage}`, itemIds[stage]);
}

export function supportModerationWorkerToken(chart: Chart) {
  return credential(
    chart,
    "support-moderation-worker",
    "j3vg7qtsehfd2v537qz525svia",
  );
}

export function supportModerationEnvironment(chart: Chart) {
  return {
    SUPPORT_MODERATION_WORKER_TOKEN: supportModerationWorkerToken(chart),
    SUPPORT_MODERATION_GATEWAY_KEY: credential(
      chart,
      "support-moderation-llm-gateway",
      "cp4ikhukukwd4vfideebad3tqu",
      "LLM_GATEWAY_API_KEY",
    ),
    SUPPORT_SCOUT_PROD_IMAGE_ORIGIN: EnvValue.fromValue(
      scoutSupportImageEndpoint("prod").url,
    ),
    SUPPORT_SCOUT_BETA_IMAGE_ORIGIN: EnvValue.fromValue(
      scoutSupportImageEndpoint("beta").url,
    ),
    SUPPORT_SCOUT_PROD_IMAGE_TOKEN: scoutSupportImageToken(chart, "prod"),
    SUPPORT_SCOUT_BETA_IMAGE_TOKEN: scoutSupportImageToken(chart, "beta"),
  };
}
