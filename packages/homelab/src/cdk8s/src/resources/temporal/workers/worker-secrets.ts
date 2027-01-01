import type { Chart } from "cdk8s";
import { EnvValue, Secret, Volume, type ISecret } from "cdk8s-plus-31";
import { tailnetFqdn } from "homelab/src/platform-model.ts";
import {
  DELIVERY_ENDPOINT,
  FEEDS_ENDPOINT,
  ORANGE_INTERNAL_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { seaweedfsS3 } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";

/** The Iris host serves encrypted backups here, and nothing else. */
export const IRIS_BACKUP_PORT = 8446;

/** Read-only Delivery API access for the infra worker's agent dispatches. */
export function deliveryReadEnv(secret: ISecret): Record<string, EnvValue> {
  return {
    DELIVERY_API_URL: EnvValue.fromValue(DELIVERY_ENDPOINT.url),
    DELIVERY_READ_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "DELIVERY_READ_TOKEN",
    }),
  };
}

export function createOperationsSecretVolumes(chart: Chart) {
  const ddnsApiTokenItem = onePasswordSecret(
    chart,
    "temporal-ddns-api-token-1p",
    "nhyb6lnjpvjsau2gkmb7n42oeq",
    { name: "temporal-ddns-api-token" },
  );
  const ddnsApiTokenSecret = Secret.fromSecretName(
    chart,
    "temporal-ddns-api-token-secret",
    ddnsApiTokenItem.name,
  );
  const ddnsApiTokenVolume = Volume.fromSecret(
    chart,
    "temporal-ddns-api-token-volume",
    ddnsApiTokenSecret,
    {
      name: "ddns-api-token",
      items: { api_token: { path: "api-token" } },
      defaultMode: 0o400,
    },
  );
  const gitBackupTokenItem = onePasswordSecret(
    chart,
    "temporal-git-backup-github-token-1p",
    "zshiow4egtiuec5n7stcskyxmm",
    { name: "temporal-git-backup-github-token" },
  );
  const gitBackupTokenSecret = Secret.fromSecretName(
    chart,
    "temporal-git-backup-github-token-secret",
    gitBackupTokenItem.name,
  );
  const gitBackupTokenVolume = Volume.fromSecret(
    chart,
    "temporal-git-backup-github-token-volume",
    gitBackupTokenSecret,
    {
      name: "git-backup-github-token",
      items: { password: { path: "password" } },
      defaultMode: 0o400,
    },
  );
  return { ddnsApiTokenVolume, gitBackupTokenVolume };
}

export function createBillingWorkerSecrets(chart: Chart) {
  const openAiUsageMonitorItem = onePasswordSecret(
    chart,
    "temporal-openai-usage-monitor-1p",
    "openai-usage-monitor",
    { name: "temporal-openai-usage-monitor" },
  );
  const openAiUsageMonitorSecret = Secret.fromSecretName(
    chart,
    "temporal-openai-usage-monitor-secret",
    openAiUsageMonitorItem.name,
  );
  const billingAntiCaptchaItem = onePasswordSecret(
    chart,
    "temporal-billing-anti-captcha-1p",
    "xopb2rmxjbgsxcl6vbq6yu2e24",
    { name: "temporal-billing-anti-captcha" },
  );
  const billingAntiCaptchaSecret = Secret.fromSecretName(
    chart,
    "temporal-billing-anti-captcha-secret",
    billingAntiCaptchaItem.name,
  );
  const billingAirVpnItem = onePasswordSecret(
    chart,
    "temporal-billing-airvpn-1p",
    "74rqjncejp7rpgelymnmul5ssm",
    { name: "temporal-billing-airvpn" },
  );
  const billingAirVpnSecret = Secret.fromSecretName(
    chart,
    "temporal-billing-airvpn-secret",
    billingAirVpnItem.name,
  );
  return {
    openAiUsageMonitorSecret,
    billingAntiCaptchaSecret,
    billingAirVpnSecret,
  };
}

export function createWebInsightsWorkerSecrets(chart: Chart) {
  const googleWebInsightsItem = onePasswordSecret(
    chart,
    "temporal-google-web-insights-1p",
    "toolkit-google-web-insights",
    { name: "temporal-google-web-insights" },
  );
  const googleWebInsightsSecret = Secret.fromSecretName(
    chart,
    "temporal-google-web-insights-secret",
    googleWebInsightsItem.name,
  );
  const bingWebmasterItem = onePasswordSecret(
    chart,
    "temporal-bing-webmaster-1p",
    "toolkit-bing-webmaster",
    { name: "temporal-bing-webmaster" },
  );
  const bingWebmasterSecret = Secret.fromSecretName(
    chart,
    "temporal-bing-webmaster-secret",
    bingWebmasterItem.name,
  );
  const cloudflareWebInsightsItem = onePasswordSecret(
    chart,
    "temporal-cloudflare-web-insights-1p",
    "vp4l6tpe2cly6q4w5aremgvnbe",
    { name: "temporal-cloudflare-web-insights" },
  );
  const cloudflareWebInsightsSecret = Secret.fromSecretName(
    chart,
    "temporal-cloudflare-web-insights-secret",
    cloudflareWebInsightsItem.name,
  );
  const inventoryItem = onePasswordSecret(
    chart,
    "temporal-backblaze-inventory-1p",
    "backblaze-inventory",
    { name: "temporal-backblaze-inventory" },
  );
  const backblazeInventorySecret = Secret.fromSecretName(
    chart,
    "temporal-backblaze-inventory-secret",
    inventoryItem.name,
  );
  return {
    googleWebInsightsSecret,
    bingWebmasterSecret,
    cloudflareWebInsightsSecret,
    backblazeInventorySecret,
  };
}

export function webInsightsWorkerEnv(props: {
  googleWebInsightsSecret: ISecret;
  bingWebmasterSecret: ISecret;
  cloudflareWebInsightsSecret: ISecret;
  backblazeInventorySecret: ISecret;
}): Record<string, EnvValue> {
  return {
    BACKBLAZE_INVENTORY_KEY_ID: EnvValue.fromSecretValue({
      secret: props.backblazeInventorySecret,
      key: "B2_ACCESS_KEY_ID",
    }),
    BACKBLAZE_INVENTORY_KEY: EnvValue.fromSecretValue({
      secret: props.backblazeInventorySecret,
      key: "B2_SECRET_ACCESS_KEY",
    }),
    GSC_SERVICE_ACCOUNT_JSON: EnvValue.fromSecretValue({
      secret: props.googleWebInsightsSecret,
      key: "GSC_SERVICE_ACCOUNT_JSON",
    }),
    GOOGLE_WEB_INSIGHTS_API_KEY: EnvValue.fromSecretValue({
      secret: props.googleWebInsightsSecret,
      key: "GOOGLE_WEB_INSIGHTS_API_KEY",
    }),
    BING_WEBMASTER_API_KEY: EnvValue.fromSecretValue({
      secret: props.bingWebmasterSecret,
      key: "BING_WEBMASTER_API_KEY",
    }),
    CLOUDFLARE_WEB_INSIGHTS_API_TOKEN: EnvValue.fromSecretValue({
      secret: props.cloudflareWebInsightsSecret,
      key: "credential",
    }),
  };
}

export function createRepoWorkerServiceSecrets(chart: Chart) {
  const feedsAuthItem = onePasswordSecret(
    chart,
    "temporal-feeds-auth-1p",
    "hs2u3hto2k2e77sdjceh6pkuru",
    { name: "feeds-auth" },
  );
  const feedsAuthSecret = Secret.fromSecretName(
    chart,
    "temporal-feeds-auth-secret",
    feedsAuthItem.name,
  );
  const orangeAuthItem = onePasswordSecret(
    chart,
    "temporal-orange-auth-1p",
    "orange",
    { name: "orange-auth" },
  );
  const orangeAuthSecret = Secret.fromSecretName(
    chart,
    "temporal-orange-auth-secret",
    orangeAuthItem.name,
  );
  const irisBackupItem = onePasswordSecret(
    chart,
    "temporal-iris-backup-1p",
    "bzirwwkixgorh4mbv6hvdeyq3q",
    { name: "temporal-iris-backup" },
  );
  const irisBackupSecret = Secret.fromSecretName(
    chart,
    "temporal-iris-backup-secret",
    irisBackupItem.name,
  );
  return { feedsAuthSecret, orangeAuthSecret, irisBackupSecret };
}

export function repoWorkerServiceEnv(props: {
  feedsAuthSecret: ISecret;
  orangeAuthSecret: ISecret;
  irisBackupSecret: ISecret;
}): Record<string, EnvValue> {
  return {
    FEEDS_URL: EnvValue.fromValue(FEEDS_ENDPOINT.url),
    FEEDS_MACHINE_TOKEN: EnvValue.fromSecretValue({
      secret: props.feedsAuthSecret,
      key: "FEEDS_MACHINE_TOKEN",
    }),
    ORANGE_INTERNAL_URL: EnvValue.fromValue(ORANGE_INTERNAL_ENDPOINT.url),
    ORANGE_MACHINE_TOKEN: EnvValue.fromSecretValue({
      secret: props.orangeAuthSecret,
      key: "ORANGE_MACHINE_TOKEN",
    }),
    IRIS_BACKUP_URL: EnvValue.fromValue(
      `https://${tailnetFqdn("jobs")}:${String(IRIS_BACKUP_PORT)}/backup`,
    ),
    IRIS_BACKUP_TOKEN: EnvValue.fromSecretValue({
      secret: props.irisBackupSecret,
      key: "password",
    }),
    ...seaweedfsS3.bucketEnv("IRIS_BACKUP_S3_BUCKET", "temporal"),
  };
}
