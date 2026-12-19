import type { Chart } from "cdk8s";
import { EnvValue, Secret, type VolumeMount } from "cdk8s-plus-31";
import type { Stage } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-charts/scout.ts";
import { scoutPostgreSQLServerName } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/scout-db.ts";
import { homelabCaBundleVolume } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import { HOMELAB_CA_BUNDLE_FILE } from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";

const DATABASE_CA_DIRECTORY = "/run/scout-db-ca";

/**
 * Scout's PostgreSQL connection: the postgres-operator credentials secret
 * ({username}.{cluster}.credentials...; see resources/postgres/scout-db.ts),
 * the cluster CA bundle mount, and a DATABASE_URL that verifies the server
 * chain and hostname. DATABASE_URL is composed via K8s $(VAR) substitution,
 * which only sees env vars defined EARLIER in the list, so callers must
 * spread `env` FIRST (same load-bearing ordering as Bugsink).
 */
export function scoutDatabaseConnection(
  chart: Chart,
  stage: Stage,
): { env: Record<string, EnvValue>; trustMount: VolumeMount } {
  const credentials = Secret.fromSecretName(
    chart,
    "scout-pg-secret-ref",
    `scout.scout-${stage}-postgresql.credentials.postgresql.acid.zalan.do`,
  );
  const tls = new URLSearchParams({
    sslmode: "verify-full",
    sslrootcert: `${DATABASE_CA_DIRECTORY}/${HOMELAB_CA_BUNDLE_FILE}`,
  });
  return {
    env: {
      DB_USER: EnvValue.fromSecretValue({
        secret: credentials,
        key: "username",
      }),
      DB_PASSWORD: EnvValue.fromSecretValue({
        secret: credentials,
        key: "password",
      }),
      DATABASE_URL: EnvValue.fromValue(
        `postgresql://$(DB_USER):$(DB_PASSWORD)@${scoutPostgreSQLServerName(stage)}:5432/scout?${tls.toString()}`,
      ),
    },
    trustMount: {
      path: DATABASE_CA_DIRECTORY,
      volume: homelabCaBundleVolume(chart, "scout-database-trust"),
      readOnly: true,
    },
  };
}
