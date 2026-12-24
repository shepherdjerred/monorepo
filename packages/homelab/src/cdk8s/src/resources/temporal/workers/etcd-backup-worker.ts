import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  EmptyDirMedium,
  EnvValue,
  Secret,
  type ISecret,
  Volume,
} from "cdk8s-plus-31";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { telemetryEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  dnsEgressRule,
  externalHttpsEgressRule,
  lokiOtlpEgress,
  otlpEgress,
  prometheusIngressRule,
  talosApiEgressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { temporalAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/address.ts";
import { temporalMetricsAddressEnv } from "@shepherdjerred/homelab/cdk8s/src/resources/temporal/telemetry.ts";
import { createTemporalDomainWorker } from "./domain-worker.ts";

/**
 * The hand-made item holding `TALOSCONFIG_YAML`, a client certificate with only
 * the `os:etcd:backup` role, and `AGE_RECIPIENT`, the public key snapshots are
 * encrypted to. The matching private key is deliberately in neither this item
 * nor this vault: the cluster's 1Password operator can read the whole vault.
 */
export const ETCD_BACKUP_ITEM = "etcd-snapshot-worker";

/** A key scoped to the snapshot bucket (OpenTofu `backblaze` stack). */
export const BACKBLAZE_ETCD_SNAPSHOTS_ITEM = "backblaze-etcd-snapshots";

const COMPONENT = "etcd-backup-worker";
const WORK_DIR = "/run/etcd-snapshot";

/**
 * Takes the etcd snapshots. It is its own pod because a snapshot holds every
 * Kubernetes Secret: nothing else shares a pod with the credential that takes
 * one, and this pod gets no Kubernetes identity, shared credentials or cluster
 * services beyond what a Temporal worker needs to run.
 */
export function createTemporalEtcdBackupWorker(
  chart: Chart,
  props: { serverServiceName: string },
) {
  const secret = (id: string, item: string): ISecret =>
    Secret.fromSecretName(
      chart,
      `${id}-secret`,
      onePasswordSecret(chart, `${id}-1p`, item, { name: id }).name,
    );
  const access = secret("temporal-etcd-backup", ETCD_BACKUP_ITEM);
  const bucketKey = secret(
    "temporal-etcd-backup-bucket",
    BACKBLAZE_ETCD_SNAPSHOTS_ITEM,
  );

  const deployment = createTemporalDomainWorker(chart, {
    name: "temporal-etcd-backup-worker",
    component: COMPONENT,
    featureFlagsEnabled: false,
    automountServiceAccountToken: false,
    cpuRequest: Cpu.millis(50),
    cpuLimit: Cpu.millis(2000),
    memoryRequest: Size.mebibytes(256),
    // The work directory counts against this limit: a snapshot (0.5 GiB in
    // 2026-12, at most etcd's 2 GiB quota) plus its ciphertext in memory.
    memoryLimit: Size.gibibytes(4),
    envVariables: {
      ...temporalAddressEnv(props.serverServiceName),
      TEMPORAL_NAMESPACE: EnvValue.fromValue("prod"),
      ...temporalMetricsAddressEnv(),
      TEMPORAL_WORKER_ROLE: EnvValue.fromValue("etcd-backup"),
      FEATURE_FLAGS_MODE: EnvValue.fromValue("disabled"),
      ENVIRONMENT: EnvValue.fromValue("production"),
      ...telemetryEnv({ serviceName: "temporal-etcd-backup-worker" }),
      TALOSCONFIG: EnvValue.fromValue("/etc/talos/config"),
      ETCD_SNAPSHOT_WORK_DIR: EnvValue.fromValue(WORK_DIR),
      ETCD_SNAPSHOT_AGE_RECIPIENT: EnvValue.fromSecretValue({
        secret: access,
        key: "AGE_RECIPIENT",
      }),
      ETCD_SNAPSHOT_S3_ENDPOINT: EnvValue.fromValue(
        "https://s3.us-west-004.backblazeb2.com",
      ),
      ETCD_SNAPSHOT_S3_REGION: EnvValue.fromValue("us-west-004"),
      ETCD_SNAPSHOT_S3_BUCKET: EnvValue.fromValue("sjerred-etcd-snapshots"),
      ETCD_SNAPSHOT_S3_ACCESS_KEY_ID: EnvValue.fromSecretValue({
        secret: bucketKey,
        key: "B2_ACCESS_KEY_ID",
      }),
      ETCD_SNAPSHOT_S3_SECRET_ACCESS_KEY: EnvValue.fromSecretValue({
        secret: bucketKey,
        key: "B2_SECRET_ACCESS_KEY",
      }),
    },
    volumeMounts: [
      {
        path: "/etc/talos",
        volume: Volume.fromSecret(
          chart,
          "temporal-etcd-backup-talosconfig",
          access,
          {
            name: "talosconfig",
            items: { TALOSCONFIG_YAML: { path: "config" } },
            defaultMode: 0o400,
          },
        ),
        readOnly: true,
      },
      {
        path: WORK_DIR,
        // Memory, so the plaintext database never reaches a disk.
        volume: Volume.fromEmptyDir(
          chart,
          "temporal-etcd-backup-work",
          "etcd-snapshot",
          { medium: EmptyDirMedium.MEMORY, sizeLimit: Size.gibibytes(3) },
        ),
      },
    ],
  });
  deployment.metadata.addAnnotation(
    "operator.1password.io/auto-restart",
    "true",
  );

  // Beyond a Temporal worker's own dependencies: the Talos API, and HTTPS to
  // public addresses. NetworkPolicy cannot name Backblaze's hostname, and its
  // addresses are not published as stable.
  new KubeNetworkPolicy(chart, `${COMPONENT}-network-policy`, {
    metadata: { name: `temporal-${COMPONENT}-netpol` },
    spec: {
      podSelector: { matchLabels: { component: COMPONENT } },
      policyTypes: ["Ingress", "Egress"],
      ingress: [prometheusIngressRule([9464, 9465])],
      egress: [
        dnsEgressRule(),
        {
          to: [{ podSelector: { matchLabels: { app: "temporal-server" } } }],
          ports: [tcp(7233)],
        },
        otlpEgress(),
        lokiOtlpEgress(),
        talosApiEgressRule(),
        externalHttpsEgressRule(),
      ],
    },
  });
  return deployment;
}
