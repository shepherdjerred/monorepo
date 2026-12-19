import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  Cpu,
  DeploymentStrategy,
  EnvValue,
  FsGroupChangePolicy,
  PercentOrAbsolute,
  Secret,
  Volume,
  type ISecret,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import { restrictedContainer } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import {
  errorsEnv,
  otelEnv,
} from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/runtime-env.ts";
import { FirstPartyWebService } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/web-service.ts";
import {
  blackboxProbeIngressRule,
  dnsEgressRule,
  errorsEgress,
  nsPeer,
  otlpEgress,
  prometheusIngressRule,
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
export const CHARTS_ACTIVE = true;

const CHARTS_PORT = 7370;
const CHARTS_UID = 1000;
const CHARTS_DATA_PATH = "/var/lib/charts";
const CHARTS_AUTH_MOUNT_PATH = "/run/secrets/charts-auth";

const CHARTS_RESOURCES = {
  cpu: { request: Cpu.millis(25), limit: Cpu.millis(500) },
  memory: { request: Size.mebibytes(64), limit: Size.mebibytes(256) },
};

function buildChartsEnv(authSecret: ISecret): Record<string, EnvValue> {
  return {
    HOME: EnvValue.fromValue("/tmp"),
    HOST: EnvValue.fromValue("0.0.0.0"),
    PORT: EnvValue.fromValue(String(CHARTS_PORT)),
    ...errorsEnv({
      projectId: 42,
      publicKey: "fab44c6c7b5346f1af1ef2cd88f2a612",
    }),
    ...otelEnv("charts"),
    CHARTS_DATA_DIR: EnvValue.fromValue(CHARTS_DATA_PATH),
    CHARTS_BASIC_AUTH_USER: EnvValue.fromSecretValue({
      secret: authSecret,
      key: "username",
    }),
    CHARTS_BASIC_AUTH_PASS_FILE: EnvValue.fromValue(
      `${CHARTS_AUTH_MOUNT_PATH}/password`,
    ),
  };
}

// Policed workloads in `delivery` and `temporal` reach Charts over tailnet
// HTTPS (`tailscale`), not direct in-cluster HTTP on port 7370.
// CI step pods are absent: they reach Charts over the tailnet, and their own
// Egress policy (`woodpecker-step-netpol`) opens no in-cluster path to port
// 7370. Add `woodpecker-ci` back together with that Egress rule.
const CONSUMER_NAMESPACES = [
  "tailscale",
  "argocd",
  "delivery-platform-jobs",
  "delivery-worker-jobs",
] as const;

export function createChartsDeployment(chart: Chart) {
  let authVolume: Volume | undefined;
  const webService = new FirstPartyWebService(chart, "charts-web-service", {
    name: "charts",
    port: CHARTS_PORT,
    probes: { live: "/healthz", ready: "/readyz" },
    deployment: {
      // Surge one pod so the old one serves until the new one is Ready: a
      // Recreate rollout takes the Helm repository offline and fails every
      // Argo sync, CI upload and Delivery check that lands in it. Overlap is
      // safe: the PV's node affinity puts both pods on one node, where the
      // ReadWriteOnce claim mounts twice; SQLite WAL serves two processes, and
      // the server holds a `flock` on the data dir for every write.
      strategy: DeploymentStrategy.rollingUpdate({
        maxSurge: PercentOrAbsolute.absolute(1),
        maxUnavailable: PercentOrAbsolute.absolute(0),
      }),
      automountServiceAccountToken: false,
      securityContext: {
        fsGroup: CHARTS_UID,
        fsGroupChangePolicy: FsGroupChangePolicy.ON_ROOT_MISMATCH,
      },
    },
    data: {
      id: "charts-data",
      storage: Size.gibibytes(8),
      path: CHARTS_DATA_PATH,
    },
    containers: () => {
      const authItem = onePasswordSecret(
        chart,
        "charts-basic-auth-1p",
        "wwoism5fsvmbisv4ef47yxqy2i",
        { name: "charts-basic-auth" },
      );
      const authSecret = Secret.fromSecretName(
        chart,
        "charts-basic-auth-secret",
        authItem.name,
      );
      authVolume = Volume.fromSecret(
        chart,
        "charts-basic-auth-volume",
        authSecret,
        {
          name: "charts-basic-auth",
          items: { password: { path: "password" } },
          defaultMode: 0o400,
        },
      );
      return {
        server: {
          image: firstPartyImageRecipe("charts"),
          securityContext: restrictedContainer(CHARTS_UID),
          resources: CHARTS_RESOURCES,
          envVariables: buildChartsEnv(authSecret),
        },
      };
    },
    serviceName: "charts",
    tailscale: {
      probePath: "/healthz",
      hosts: [
        {
          id: "charts-ingress",
          host: tailnetService("charts"),
        },
      ],
    },
    policies: [
      {
        name: "charts-app-netpol",
        selects: "app",
        ingress: [
          prometheusIngressRule([CHARTS_PORT]),
          blackboxProbeIngressRule(CHARTS_PORT),
          {
            from: CONSUMER_NAMESPACES.map((namespace) => nsPeer(namespace)),
            ports: [tcp(CHARTS_PORT)],
          },
        ],
        egress: [dnsEgressRule(), errorsEgress(), otlpEgress()],
      },
    ],
  });

  const serverContainer = webService.deployment.containers[0];
  if (serverContainer === undefined || authVolume === undefined) {
    throw new Error("Expected server container and auth volume on charts");
  }
  serverContainer.mount(CHARTS_AUTH_MOUNT_PATH, authVolume, {
    readOnly: true,
  });

  return webService;
}
