import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  PercentOrAbsolute,
  Secret,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { TEST_ENGINE_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  prismaMigrateInitContainer,
  type SingleAppDatabase,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/postgres-database.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  errorsEnv,
  flagsEnv,
  otelEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  errorsEgress,
  flagsEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { CI_TEST_ENGINE_INGEST_ITEM } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/ci-credential-items.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const TEST_ENGINE_ACTIVE = true;

const TEST_ENGINE_PORT = TEST_ENGINE_ENDPOINT.port;
const TEST_ENGINE_UID = 1000;

export function createTestEngineDeployment(
  chart: Chart,
  database: SingleAppDatabase,
) {
  const securityContext = restrictedContainer(TEST_ENGINE_UID);
  const dbEnv = database.env;
  return new FirstPartyWebService(chart, "test-engine-web-service", {
    name: "test-engine",
    port: TEST_ENGINE_PORT,
    probes: {
      live: "/healthz",
      // `/readyz` pings PostgreSQL. Liveness must not, or a database outage
      // would restart the pod.
      ready: "/readyz",
      startup: { failureThreshold: 18 },
    },
    deployment: {
      metadata: { labels: { app: "test-engine" } },
      // CI doesn't retry an upload, so the old pod serves until the new one has
      // migrated and is Ready. Migrations must work with the previous release.
      strategy: DeploymentStrategy.rollingUpdate({
        maxSurge: PercentOrAbsolute.absolute(1),
        maxUnavailable: PercentOrAbsolute.absolute(0),
      }),
      // An upload may take 60 s; stopping waits for it.
      terminationGracePeriod: Duration.seconds(75),
      automountServiceAccountToken: false,
    },
    containers: () => {
      const ingestItem = onePasswordSecret(
        chart,
        "test-engine-ingest-1p",
        CI_TEST_ENGINE_INGEST_ITEM,
        { name: "test-engine-ingest-secrets" },
      );
      const ingestSecret = Secret.fromSecretName(
        chart,
        "test-engine-ingest-secret",
        ingestItem.name,
      );
      return {
        init: [
          prismaMigrateInitContainer({
            image: firstPartyImageRecipe("test-engine"),
            securityContext,
            dbEnv,
            command: ["/usr/local/bin/test-engine", "--migrate"],
          }),
        ],
        server: {
          image: firstPartyImageRecipe("test-engine"),
          securityContext,
          resources: {
            cpu: { request: Cpu.millis(50), limit: Cpu.millis(500) },
            memory: {
              request: Size.mebibytes(128),
              limit: Size.mebibytes(512),
            },
          },
          envVariables: {
            ...dbEnv,
            // Bun writes runtime state under $HOME; the root filesystem is
            // read-only, so HOME points at the writable emptyDir.
            HOME: EnvValue.fromValue("/tmp"),
            HOST: EnvValue.fromValue("0.0.0.0"),
            PORT: EnvValue.fromValue(String(TEST_ENGINE_PORT)),
            ENVIRONMENT: EnvValue.fromValue("production"),
            CHECKPOINT_DISABLE: EnvValue.fromValue("1"),
            TEST_ENGINE_INGEST_TOKEN: EnvValue.fromSecretValue({
              secret: ingestSecret,
              key: "TEST_ENGINE_INGEST_TOKEN",
            }),
            ...errorsEnv({
              projectId: 48,
              publicKey: "c2d8e4f1a9b7435091f6a3c8d5e27b49",
            }),
            ...otelEnv("test-engine"),
            ...flagsEnv({ deployment: "test-engine/prod" }),
          },
        },
      };
    },
    serviceName: "test-engine",
    tailscale: {
      probePath: "/healthz",
      hosts: [
        {
          id: "test-engine-ingress",
          host: tailnetService("tests"),
        },
      ],
    },
    policies: [
      {
        name: "test-engine-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([TEST_ENGINE_PORT]),
          blackboxProbeIngressRule(TEST_ENGINE_PORT),
          {
            from: [
              nsPeer("tailscale"),
              {
                ...nsPeer("temporal"),
                podSelector: {
                  matchLabels: { component: "scout-worker" },
                },
              },
            ],
            ports: [tcp(TEST_ENGINE_PORT)],
          },
        ],
        egress: [
          dnsEgressRule(),
          database.egress,
          errorsEgress(),
          flagsEgress(),
          otlpEgress(),
        ],
      },
    ],
  });
}
