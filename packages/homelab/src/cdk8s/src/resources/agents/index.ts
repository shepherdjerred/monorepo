import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  Secret,
  Volume,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  AGENTS_ENDPOINT,
  ERRORS_INGEST_ENDPOINT,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  type SingleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import {
  bunServerEnv,
  seaweedfsS3,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  dnsEgressRule,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  seaweedfsEgress,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { OTLP_GATEWAY_BASE_URL } from "@shepherdjerred/homelab/cdk8s/src/misc/otlp.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const AGENTS_ACTIVE = true;

const AGENTS_UID = 1000;
const ARCHIVE_PATH = "/archive";
const INGRESS_ID = "agents-ingress";

/**
 * Database environment with `DB_USER` and `DB_PASSWORD` declared ahead of
 * `AGENTS_DATABASE_URL` so kubelet expands `$(DB_USER)` and `$(DB_PASSWORD)`.
 */
function agentsDatabaseEnv(
  database: SingleAppDatabase,
): Record<string, EnvValue> {
  const { DATABASE_URL: url, ...credentials } = database.env;
  if (url === undefined) {
    throw new Error("singleAppDatabase must provide DATABASE_URL");
  }
  return { ...credentials, AGENTS_DATABASE_URL: url };
}

export function createAgentsDeployment(
  chart: Chart,
  database: SingleAppDatabase,
) {
  const agentsHost = tailnetService("agents");
  const securityContext = restrictedContainer(AGENTS_UID);
  const dbEnv = agentsDatabaseEnv(database);
  const service = new FirstPartyWebService(chart, "agents-web-service", {
    name: AGENTS_ENDPOINT.app,
    port: AGENTS_ENDPOINT.port,
    probes: {
      live: "/healthz",
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      metadata: { labels: { app: AGENTS_ENDPOINT.app } },
      strategy: DeploymentStrategy.recreate(),
      securityContext: { fsGroup: AGENTS_UID },
      automountServiceAccountToken: false,
    },
    containers: () => {
      const item = onePasswordSecret(chart, "agents-1p", "agents");
      const secret = Secret.fromSecretName(chart, "agents-secret", item.name);
      const credential = (key: string) =>
        EnvValue.fromSecretValue({ secret, key });
      const s3Item = seaweedfsS3.item(chart, "agents-seaweedfs-1p");
      const s3 = Secret.fromSecretName(chart, "agents-s3", s3Item.name);
      return {
        init: [
          prismaMigrateInitContainer({
            image: firstPartyImageRecipe("agents"),
            securityContext,
            dbEnv,
          }),
        ],
        server: {
          image: firstPartyImageRecipe("agents"),
          securityContext,
          resources: {
            cpu: { request: Cpu.millis(250), limit: Cpu.millis(1500) },
            // Cold Brim archive pull decrypts and indexes multi-GB workstation history.
            memory: { request: Size.mebibytes(512), limit: Size.gibibytes(4) },
          },
          envVariables: {
            ...dbEnv,
            ...bunServerEnv(AGENTS_ENDPOINT.port),
            ENVIRONMENT: EnvValue.fromValue("production"),
            BUGSINK_DSN: EnvValue.fromValue(
              `http://8f7335cd64e1416bbdfdc2ec6fa1b671@${ERRORS_INGEST_ENDPOINT.host}:${String(ERRORS_INGEST_ENDPOINT.port)}/30`,
            ),
            TRUSTED_PROXIES: EnvValue.fromValue("10.244.0.0/16"),
            OPERATOR_LOGINS: EnvValue.fromValue("shepherdjerred@gmail.com"),
            PUBLIC_ORIGIN: EnvValue.fromValue(agentsHost.origin),
            AGENTS_ARCHIVE_DIR: EnvValue.fromValue(ARCHIVE_PATH),
            ...seaweedfsS3.bucketEnv("BRIM_ARCHIVE_BUCKET", "agents"),
            AWS_ENDPOINT_URL_S3: EnvValue.fromValue(seaweedfsS3.endpoint),
            AWS_REGION: EnvValue.fromValue(seaweedfsS3.region),
            ...seaweedfsS3.credentialsEnv(s3),
            BRIM_SYNC_AGE_IDENTITY: credential("BRIM_SYNC_AGE_IDENTITY"),
            AGENTS_HUB_TOKEN: credential("AGENTS_HUB_TOKEN"),
            AGENTS_DEVICE_TOKEN: credential("AGENTS_DEVICE_TOKEN"),
            AGENTS_MACBOOK_PUBLISH_TOKEN: credential(
              "AGENTS_MACBOOK_PUBLISH_TOKEN",
            ),
            AGENTS_SERVICE_TOKEN: credential("AGENTS_SERVICE_TOKEN"),
            AGENTS_SCHEDULER_TOKEN: credential("AGENTS_SCHEDULER_TOKEN"),
            OTEL_EXPORTER_OTLP_ENDPOINT: EnvValue.fromValue(
              OTLP_GATEWAY_BASE_URL,
            ),
          },
        },
      };
    },
    serviceName: AGENTS_ENDPOINT.service,
    tailscale: {
      probePath: "/readyz",
      hosts: [
        {
          id: INGRESS_ID,
          host: agentsHost,
        },
      ],
    },
    policies: [
      {
        name: "agents-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([AGENTS_ENDPOINT.port]),
          {
            from: [
              {
                ...nsPeer("tailscale"),
                podSelector: {
                  matchLabels: {
                    "tailscale.com/managed": "true",
                    "tailscale.com/parent-resource-type": "ingress",
                    "tailscale.com/parent-resource-ns": "agents",
                    "tailscale.com/parent-resource": `agents-${INGRESS_ID}-ingress`,
                  },
                },
              },
              {
                ...nsPeer("alert-dashboard"),
                podSelector: { matchLabels: { app: "alert-dashboard" } },
              },
              {
                ...nsPeer("tracker"),
                podSelector: { matchLabels: { app: "tracker" } },
              },
              {
                ...nsPeer("artifacts"),
                podSelector: { matchLabels: { app: "artifacts" } },
              },
              {
                ...nsPeer("temporal"),
                podSelector: { matchLabels: { component: "infra-worker" } },
              },
            ],
            ports: [AGENTS_ENDPOINT.tcp()],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          seaweedfsEgress(),
          otlpEgress(),
          {
            to: [ERRORS_INGEST_ENDPOINT.peer()],
            ports: [ERRORS_INGEST_ENDPOINT.tcp()],
          },
        ],
      },
    ],
  });
  // Session records and their HistoryIndex cache can be reconstructed from the
  // encrypted SeaweedFS archive. Isolate decrypted local copies from backups.
  const archive = new ZfsNvmeVolume(chart, "agents-archive", {
    storage: Size.gibibytes(64),
  });
  const archiveVolume = Volume.fromPersistentVolumeClaim(
    chart,
    "agents-archive-volume",
    archive.claim,
  );
  const [server] = service.deployment.containers;
  if (server === undefined) {
    throw new Error("Agents service has no server container");
  }
  server.mount(ARCHIVE_PATH, archiveVolume);
  return service;
}
