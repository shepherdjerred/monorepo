import { EnvValue, Secret, type VolumeMount } from "cdk8s-plus-31";
import type { Chart } from "cdk8s";
import type { Stage } from "@shepherdjerred/homelab/cdk8s/src/resources/scout/topology.ts";
import { scoutPostgreSQLServerName } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/scout-db.ts";
import { homelabCaBundleVolume } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import { HOMELAB_CA_BUNDLE_FILE } from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";

const DATABASE_CA_DIRECTORY = "/run/scout-db-ca";

/**
 * Scout's PostgreSQL connection: credentials from the secret postgres-operator
 * generates ({username}.{cluster}.credentials...; see resources/postgres/scout-db.ts),
 * and the homelab CA bundle that `verify-full` checks the server certificate
 * against. Every Scout process that opens the database mounts `trustMount`.
 *
 * `DATABASE_URL` is composed via K8s $(VAR) substitution, which only sees env
 * vars defined EARLIER in the list, so `env` must be spread FIRST into a
 * container's environment (same load-bearing ordering as Bugsink).
 */
export function scoutDatabaseConnection(
  chart: Chart,
  stage: Stage,
): { env: Record<string, EnvValue>; trustMount: VolumeMount } {
  const pgSecretRef = Secret.fromSecretName(
    chart,
    "scout-pg-secret-ref",
    `scout.scout-${stage}-postgresql.credentials.postgresql.acid.zalan.do`,
  );
  const trustMount: VolumeMount = {
    path: DATABASE_CA_DIRECTORY,
    volume: homelabCaBundleVolume(chart, "scout-database-trust"),
    readOnly: true,
  };
  const tls = new URLSearchParams({
    sslmode: "verify-full",
    sslrootcert: `${DATABASE_CA_DIRECTORY}/${HOMELAB_CA_BUNDLE_FILE}`,
  });
  return {
    trustMount,
    env: {
      DB_USER: EnvValue.fromSecretValue({
        secret: pgSecretRef,
        key: "username",
      }),
      DB_PASSWORD: EnvValue.fromSecretValue({
        secret: pgSecretRef,
        key: "password",
      }),
      DATABASE_URL: EnvValue.fromValue(
        `postgresql://$(DB_USER):$(DB_PASSWORD)@${scoutPostgreSQLServerName(stage)}:5432/scout?${tls.toString()}`,
      ),
    },
  };
}
