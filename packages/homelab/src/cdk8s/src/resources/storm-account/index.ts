import type { Chart } from "cdk8s";
import { publicHostname, tailnetService } from "homelab/src/platform-model.ts";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  Pods,
  Secret,
  Service,
} from "cdk8s-plus-31";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { STORM_ACCOUNT_INTERNAL_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import {
  bunServerEnv,
  errorsEnv,
  flagsEnv,
  otelEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  cloudflareTunnelIngressRule,
  dnsEgressRule,
  errorsEgress,
  flagsEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

export const STORM_ACCOUNT_ACTIVE = true;
export const STORM_ACCOUNT_PUBLIC_PORT = 7424;
export const STORM_ACCOUNT_METRICS_PORT = 9464;

export function createStormAccountDeployment(chart: Chart) {
  const web = new FirstPartyWebService(chart, "storm-account-web-service", {
    name: "storm-account",
    port: STORM_ACCOUNT_PUBLIC_PORT,
    metricsPort: STORM_ACCOUNT_METRICS_PORT,
    probes: { live: "/healthz", ready: "/healthz" },
    deployment: {
      strategy: DeploymentStrategy.recreate(),
      automountServiceAccountToken: false,
      securityContext: { fsGroup: 1000 },
    },
    data: {
      id: "storm-account-data",
      storage: Size.gibibytes(2),
      path: "/var/lib/storm-account",
    },
    containers: () => {
      const item = onePasswordSecret(
        chart,
        "storm-account-secrets-1p",
        "storm-account",
        {
          name: "storm-account-secrets",
        },
      );
      const secret = Secret.fromSecretName(
        chart,
        "storm-account-secret-ref",
        item.name,
      );
      return {
        server: {
          image: firstPartyImageRecipe("storm-account"),
          securityContext: restrictedContainer(1000),
          resources: {
            cpu: { request: Cpu.millis(25), limit: Cpu.millis(250) },
            memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
          },
          envVariables: {
            ...bunServerEnv(STORM_ACCOUNT_PUBLIC_PORT),
            STORM_ACCOUNT_INTERNAL_PORT: EnvValue.fromValue(
              String(STORM_ACCOUNT_INTERNAL_ENDPOINT.port),
            ),
            STORM_ACCOUNT_METRICS_PORT: EnvValue.fromValue(
              String(STORM_ACCOUNT_METRICS_PORT),
            ),
            STORM_ACCOUNT_PUBLIC_ORIGIN: EnvValue.fromValue(
              "https://account.ts-mc.net",
            ),
            STORM_ACCOUNT_LOGIN_HMAC_KEY: EnvValue.fromSecretValue({
              secret,
              key: "STORM_ACCOUNT_LOGIN_HMAC_KEY",
            }),
            STORM_ACCOUNT_INTERNAL_TOKEN: EnvValue.fromSecretValue({
              secret,
              key: "STORM_ACCOUNT_INTERNAL_TOKEN",
            }),
            ...flagsEnv({ deployment: "storm/prod" }),
            ...errorsEnv({
              projectId: 47,
              publicKey: "a7f3c1e8b4d249068e5a2f9c71b40d63",
            }),
            ...otelEnv("storm-account"),
          },
        },
      };
    },
    serviceName: "storm-account",
    cloudflare: {
      id: "storm-account-cf-tunnel",
      hostname: publicHostname("account.ts-mc.net"),
      probePath: "/healthz",
    },
    tailscale: {
      probePath: "/healthz",
      hosts: [
        {
          id: "storm-account-ingress",
          host: tailnetService("storm-account"),
        },
      ],
    },
    policies: [
      {
        name: "storm-account-app-netpol",
        selects: "app",
        ingress: [
          cloudflareTunnelIngressRule([STORM_ACCOUNT_PUBLIC_PORT]),
          {
            from: [nsPeer("tailscale")],
            ports: [tcp(STORM_ACCOUNT_PUBLIC_PORT)],
          },
          prometheusIngressRule([
            STORM_ACCOUNT_PUBLIC_PORT,
            STORM_ACCOUNT_METRICS_PORT,
          ]),
          blackboxProbeIngressRule(STORM_ACCOUNT_PUBLIC_PORT),
          {
            from: [
              {
                ...nsPeer("minecraft-tsmc"),
                podSelector: {
                  matchLabels: {
                    "app.kubernetes.io/instance": "minecraft-tsmc",
                    "app.kubernetes.io/name": "minecraft",
                  },
                },
              },
            ],
            ports: [STORM_ACCOUNT_INTERNAL_ENDPOINT.tcp()],
          },
        ],
        egress: [dnsEgressRule(), flagsEgress(), errorsEgress(), otlpEgress()],
      },
    ],
  });
  const container = web.deployment.containers[0];
  if (container === undefined)
    throw new Error("Storm Account is missing its server container");
  container.addPort({
    name: STORM_ACCOUNT_INTERNAL_ENDPOINT.portName,
    number: STORM_ACCOUNT_INTERNAL_ENDPOINT.port,
  });
  new Service(chart, "storm-account-internal-service", {
    metadata: { name: STORM_ACCOUNT_INTERNAL_ENDPOINT.service },
    selector: Pods.select(chart, "storm-account-internal-selector", {
      labels: { app: STORM_ACCOUNT_INTERNAL_ENDPOINT.app },
    }),
    ports: [
      {
        name: STORM_ACCOUNT_INTERNAL_ENDPOINT.portName,
        port: STORM_ACCOUNT_INTERNAL_ENDPOINT.port,
      },
    ],
  });
  return web;
}
