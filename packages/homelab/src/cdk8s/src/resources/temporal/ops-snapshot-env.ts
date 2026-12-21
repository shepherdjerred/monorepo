import type { Chart } from "cdk8s";
import { EnvValue, Secret, type ISecret } from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  ANALYTICS_ADMIN_ENDPOINT,
  EXPERIMENTS_INTERNAL_ENDPOINT,
  GOLINK_ENDPOINT,
  TRACKER_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { experimentsHubConfig } from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";

function pinterestAdsSyncEnv(chart: Chart): Record<string, EnvValue> {
  const item = onePasswordSecret(
    chart,
    "temporal-pinterest-ads-1p",
    "pinterest-ads-api",
    { name: "temporal-pinterest-ads" },
  );
  const secret = Secret.fromSecretName(
    chart,
    "temporal-pinterest-ads-secret",
    item.name,
  );
  return {
    PINTEREST_CLIENT_ID: EnvValue.fromSecretValue({
      secret,
      key: "PINTEREST_CLIENT_ID",
    }),
    PINTEREST_CLIENT_SECRET: EnvValue.fromSecretValue({
      secret,
      key: "PINTEREST_CLIENT_SECRET",
    }),
    PINTEREST_REFRESH_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "PINTEREST_REFRESH_TOKEN",
    }),
  };
}

/**
 * Environment for the ops-snapshot collector, digest trigger, and Pinterest
 * Ads Analytics sync on the infra worker. The URLs are in-cluster bootstrap
 * addresses; credentials come from dedicated 1Password items. Prometheus,
 * Bugsink, Woodpecker, GitHub App, and talosconfig access come from the
 * homelab-audit environment the infra worker already carries.
 */
export function opsSnapshotEnv(
  chart: Chart,
  secret: ISecret,
  analyticsAuthSecret: ISecret,
): Record<string, EnvValue> {
  return {
    OPS_DASHBOARD_URL: EnvValue.fromValue(
      "http://alert-dashboard-alert-dashboard-service.alert-dashboard:7341",
    ),
    ALERTMANAGER_URL: EnvValue.fromValue(
      "http://prometheus-kube-prometheus-alertmanager.prometheus:9093",
    ),
    GOLINK_URL: EnvValue.fromValue(GOLINK_ENDPOINT.url),
    LOKI_URL: EnvValue.fromValue("http://loki.loki.svc.cluster.local:3100"),
    TEMPO_URL: EnvValue.fromValue("http://tempo.tempo.svc.cluster.local:3200"),
    OPS_INGEST_TOKEN: EnvValue.fromSecretValue({
      secret,
      key: "OPS_INGEST_TOKEN",
    }),
    TRACKER_URL: EnvValue.fromValue(TRACKER_ENDPOINT.url),
    TRACKER_PUBLIC_URL: EnvValue.fromValue(tailnetService("tracker").origin),
    ANALYTICS_URL: EnvValue.fromValue(ANALYTICS_ADMIN_ENDPOINT.url),
    ANALYTICS_INTERNAL_TOKEN: EnvValue.fromSecretValue({
      secret: analyticsAuthSecret,
      key: "ANALYTICS_INTERNAL_TOKEN",
    }),
    ...pinterestAdsSyncEnv(chart),
    ...(experimentsHubConfig.active
      ? {
          EXPERIMENTS_INTERNAL_URL: EnvValue.fromValue(
            EXPERIMENTS_INTERNAL_ENDPOINT.url,
          ),
        }
      : {}),
  };
}
