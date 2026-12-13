import type { Chart } from "cdk8s";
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
import { flagsEnv } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  dnsEgressRule,
  flagsEgress,
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { firstPartyImageRecipe } from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * Activation gate. While it is false the chart publishes an inactive marker
 * and the root renders no Argo Application, so nothing deploys. Activating the
 * service is a reviewed change of its own: see the wiki how-to "Add a hosted
 * service".
 */
export const STORM_ACCOUNT_ACTIVE = false;
export const STORM_ACCOUNT_PUBLIC_PORT = 7424;
export const STORM_ACCOUNT_INTERNAL_PORT = 7425;

export function createStormAccountDeployment(chart: Chart) {
  const web = new FirstPartyWebService(chart, "storm-account-web-service", {
    name: "storm-account",
    port: STORM_ACCOUNT_PUBLIC_PORT,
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
            // Bun writes runtime state under $HOME; the root filesystem is
            // read-only, so HOME points at the writable emptyDir.
            HOME: EnvValue.fromValue("/tmp"),
            HOST: EnvValue.fromValue("0.0.0.0"),
            PORT: EnvValue.fromValue(String(STORM_ACCOUNT_PUBLIC_PORT)),
            STORM_ACCOUNT_INTERNAL_PORT: EnvValue.fromValue(
              String(STORM_ACCOUNT_INTERNAL_PORT),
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
          },
        },
      };
    },
    serviceName: "storm-account",
    tailscale: {
      probePath: "/healthz",
      hosts: [
        {
          id: "storm-account-ingress",
          // A prepared service renders nothing, so the platform model cannot
          // declare its tailnet name yet. Activation declares "storm-account" in
          // platform-model.json and replaces this with tailnetService("storm-account").
          host: {
            host: "storm-account",
            namespace: "storm-account",
            exposure: "ingress",
          },
        },
      ],
    },
    policies: [
      {
        name: "storm-account-app-netpol",
        selects: "app",
        ingress: [
          {
            from: [nsPeer("tailscale"), nsPeer("prometheus")],
            ports: [tcp(STORM_ACCOUNT_PUBLIC_PORT)],
          },
          {
            from: [nsPeer("minecraft-tsmc")],
            ports: [tcp(STORM_ACCOUNT_INTERNAL_PORT)],
          },
        ],
        egress: [dnsEgressRule(), flagsEgress()],
      },
    ],
  });
  const container = web.deployment.containers[0];
  if (container === undefined)
    throw new Error("Storm Account is missing its server container");
  container.addPort({ name: "internal", number: STORM_ACCOUNT_INTERNAL_PORT });
  new Service(chart, "storm-account-internal-service", {
    metadata: { name: "storm-account-internal" },
    selector: Pods.select(chart, "storm-account-internal-selector", {
      labels: { app: "storm-account" },
    }),
    ports: [{ name: "internal", port: STORM_ACCOUNT_INTERNAL_PORT }],
  });
  return web;
}
