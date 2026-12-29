import { Size, type Chart } from "cdk8s";
import {
  Cpu,
  EnvValue,
  type ContainerProps,
  type ISecret,
  Secret,
} from "cdk8s-plus-31";
import type { PostgresqlSpecUsers } from "@shepherdjerred/homelab/cdk8s/generated/imports/acid.zalan.do";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  postgresEgress,
  postgresOperatorIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { postgresClusterPodLabels } from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/cluster-label.ts";
import {
  createSingleAppPostgreSQL,
  singleAppDatabaseName,
  type SingleAppPostgreSQLResources,
} from "@shepherdjerred/homelab/cdk8s/src/resources/postgres/single-app-postgresql.ts";

const PG_PROTOCOL = "postgresql";
const PG_PORT = 5432;

/**
 * A PostgreSQL connection URL whose credentials are kubelet `$(VAR)`
 * references to the container's `<envPrefix>DB_USER` and
 * `<envPrefix>DB_PASSWORD`, so the password never appears in a manifest. Both
 * variables must be declared before the one holding this URL; Kubernetes
 * expands only earlier variables.
 * @param host The database host, with its port
 * @param database The database name
 * @param envPrefix Optional prefix for credential variable names (default `""`)
 */
export function buildPostgresUrlExpr(
  host: string,
  database: string,
  envPrefix = "",
): string {
  const user = `$(${envPrefix}DB_USER)`;
  const password = `$(${envPrefix}DB_` + "PASSWORD)";
  return `${PG_PROTOCOL}://${user}:${password}@${host}/${database}`;
}

type SingleAppDatabaseOptions = {
  /** Cluster `<app>-postgresql`, owner role `<app>`, database `<app>_db`. */
  app: string;
  /** Optional prefix for `DB_USER`, `DB_PASSWORD`, and `DATABASE_URL` env keys. */
  envPrefix?: string;
} & (
  | {
      /** Render the cluster in this chart with the owner's role flags. */
      provision: true;
      userFlags: PostgresqlSpecUsers[];
      postgresqlParameters?: Readonly<Record<string, string>>;
      resources?: SingleAppPostgreSQLResources;
      volumeSize?: string;
    }
  | {
      /** Connect to a cluster another chart owns. */
      provision: false;
    }
);

/** An app's connection to its own `createSingleAppPostgreSQL` cluster. */
export type SingleAppDatabase = {
  /** `<app>-postgresql`: the cluster, its Service and its pod label value. */
  readonly clusterName: string;
  /** The operator-generated owner credentials (`username`, `password`). */
  readonly credentials: ISecret;
  /**
   * `<envPrefix>DB_USER`, `<envPrefix>DB_PASSWORD` and the
   * `<envPrefix>DATABASE_URL` that expands them, in that order.
   */
  readonly env: Record<string, EnvValue>;
  /** Egress from an app pod to the cluster's pods on 5432. */
  readonly egress: ReturnType<typeof postgresEgress>;
  /**
   * An Ingress NetworkPolicy on the cluster's pods admitting the app pods
   * matching `clients` on 5432, the postgres-operator, and the cluster's own
   * pods for replication and Patroni.
   */
  createClusterIngressPolicy: (
    id: string,
    clients: Record<string, string>,
    metadata?: { name: string },
  ) => KubeNetworkPolicy;
};

/**
 * Init container that runs `prisma migrate deploy` before the app container
 * starts, using the same image and restricted security context.
 */
export function prismaMigrateInitContainer(options: {
  readonly image: string;
  readonly securityContext: ContainerProps["securityContext"];
  readonly dbEnv: Readonly<Record<string, EnvValue>>;
  readonly command?: readonly string[];
}) {
  return {
    name: "prisma-migrate",
    image: options.image,
    command:
      options.command === undefined
        ? ["bunx", "--no-install", "prisma", "migrate", "deploy"]
        : [...options.command],
    securityContext: options.securityContext,
    resources: {
      cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
      memory: {
        request: Size.mebibytes(64),
        limit: Size.mebibytes(256),
      },
    },
    envVariables: { ...options.dbEnv, HOME: EnvValue.fromValue("/tmp") },
  };
}

/**
 * A first-party app's single-instance PostgreSQL cluster and everything the
 * app needs to reach it: the operator's credentials Secret, the database
 * environment, and the NetworkPolicy rules on both sides.
 *
 * With `provision: false` the cluster belongs to another chart (Delivery's
 * operator-run data chart) and only the connection is built.
 */
export function singleAppDatabase(
  chart: Chart,
  options: SingleAppDatabaseOptions,
): SingleAppDatabase {
  const { app, envPrefix = "" } = options;
  const clusterName = `${app}-postgresql`;
  if (options.provision)
    createSingleAppPostgreSQL(chart, {
      app,
      userFlags: options.userFlags,
      ...(options.postgresqlParameters === undefined
        ? {}
        : { postgresqlParameters: options.postgresqlParameters }),
      ...(options.resources === undefined
        ? {}
        : { resources: options.resources }),
      ...(options.volumeSize === undefined
        ? {}
        : { volumeSize: options.volumeSize }),
    });
  const credentials = Secret.fromSecretName(
    chart,
    `${clusterName}-credentials`,
    `${app}.${clusterName}.credentials.postgresql.acid.zalan.do`,
  );
  return {
    clusterName,
    credentials,
    env: {
      [`${envPrefix}DB_USER`]: EnvValue.fromSecretValue({
        secret: credentials,
        key: "username",
      }),
      [`${envPrefix}DB_PASSWORD`]: EnvValue.fromSecretValue({
        secret: credentials,
        key: "password",
      }),
      [`${envPrefix}DATABASE_URL`]: EnvValue.fromValue(
        buildPostgresUrlExpr(
          `${clusterName}:${String(PG_PORT)}`,
          singleAppDatabaseName(app),
          envPrefix,
        ),
      ),
    },
    egress: postgresEgress(clusterName),
    createClusterIngressPolicy: (id, clients, metadata) =>
      new KubeNetworkPolicy(chart, id, {
        ...(metadata === undefined ? {} : { metadata }),
        spec: {
          podSelector: { matchLabels: postgresClusterPodLabels(clusterName) },
          policyTypes: ["Ingress"],
          ingress: [
            {
              from: [{ podSelector: { matchLabels: clients } }],
              ports: [tcp(PG_PORT)],
            },
            postgresOperatorIngressRule(),
            {
              from: [
                {
                  podSelector: {
                    matchLabels: postgresClusterPodLabels(clusterName),
                  },
                },
              ],
              ports: [tcp(PG_PORT), tcp(8008)],
            },
          ],
        },
      }),
  };
}
