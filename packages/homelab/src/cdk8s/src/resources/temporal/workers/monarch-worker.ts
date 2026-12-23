import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import { Cpu, EnvValue, Secret, type ISecret, Volume } from "cdk8s-plus-31";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import {
  seaweedfsS3,
  telemetryEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { createTemporalDomainWorker } from "./domain-worker.ts";

export type CreateTemporalMonarchWorkerProps = {
  serverServiceName: string;
  temporalSecret: ISecret;
};

export function createTemporalMonarchWorker(
  chart: Chart,
  props: CreateTemporalMonarchWorkerProps,
) {
  const monarchSessionItem = onePasswordSecret(
    chart,
    "temporal-monarch-session-1p",
    "btzud6jj22z6ziecnjzyvpgd44",
    { name: "temporal-monarch-session" },
  );
  const monarchSessionSecret = Secret.fromSecretName(
    chart,
    "temporal-monarch-session-secret",
    monarchSessionItem.name,
  );
  const monarchSessionVolume = Volume.fromSecret(
    chart,
    "temporal-monarch-session-volume",
    monarchSessionSecret,
    {
      name: "monarch-session",
      items: { "session.json": { path: "session.json" } },
      defaultMode: 0o400,
    },
  );

  const deployment = createTemporalDomainWorker(chart, {
    name: "temporal-monarch-worker",
    component: "monarch-worker",
    featureFlagsEnabled: false,
    automountServiceAccountToken: false,
    cpuRequest: Cpu.millis(50),
    cpuLimit: Cpu.millis(500),
    memoryRequest: Size.mebibytes(128),
    memoryLimit: Size.mebibytes(512),
    envVariables: {
      ...temporalAddressEnv(props.serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      ...temporalMetricsAddressEnv(),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("monarch"),
      FEATURE_FLAGS_MODE: EnvValue.fromValue("disabled"),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...telemetryEnv({ serviceName: "temporal-monarch-worker" }),
      S3_ENDPOINT: EnvValue.fromValue(seaweedfsS3.endpoint),
      S3_REGION: EnvValue.fromValue("us-east-1"),
      AWS_REGION: EnvValue.fromValue("us-east-1"),
      AWS_DEFAULT_REGION: EnvValue.fromValue("us-east-1"),
      S3_FORCE_PATH_STYLE: EnvValue.fromValue("true"),
      AWS_ACCESS_KEY_ID: EnvValue.fromSecretValue({
        secret: props.temporalSecret,
        key: "AWS_ACCESS_KEY_ID",
      }),
      AWS_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
        secret: props.temporalSecret,
        key: "AWS_SECRET_ACCESS_KEY",
      }),
      ...seaweedfsS3.bucketEnv("MONARCH_EXPORT_S3_BUCKET", "temporal"),
      MONARCH_SESSION_FILE: EnvValue.fromValue(
        "/run/secrets/monarch/session.json",
      ),
    },
    volumeMounts: [
      {
        path: "/run/secrets/monarch",
        volume: monarchSessionVolume,
        readOnly: true,
      },
    ],
  });

  deployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );
  return deployment;
}
