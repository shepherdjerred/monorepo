import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  Probe,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import { Size } from "cdk8s";
import {
  restrictedContainer,
  setRevisionHistoryLimit,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import versions, {
  firstPartyImageRecipe,
} from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { authenticatedGatewayContainerDefaults } from "@shepherdjerred/homelab/cdk8s/src/misc/authenticated-gateway-container.ts";
import { httpProbes } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/kubelet-probes.ts";
import {
  blackboxProbeIngressRule,
  nsPeer,
  tcp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { EXPERIMENTS_OPERATOR_LOGIN } from "@shepherdjerred/homelab/cdk8s/src/resources/experiments/index.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { mediaAppEgress } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/media-app-egress.ts";

const MAINTAINERR_PORT = 6246;
const GATEWAY_PORT = 6247;
const HEALTH_PORT = 6248;
const INGRESS_ID = "maintainerr-tailscale-ingress";

// Serve replaces client-supplied identity headers. Only the dedicated
// Tailscale proxy can reach this listener. Probes cannot assert an identity.
export const MAINTAINERR_GATEWAY_CONFIG = `{
  admin off
  auto_https off
}

:${String(GATEWAY_PORT)} {
  @operator header Tailscale-User-Login "{$OPERATOR_LOGIN}"
  handle @operator {
    reverse_proxy 127.0.0.1:${String(MAINTAINERR_PORT)} {
      header_up -Tailscale-*
    }
  }
  handle {
    respond "Forbidden" 403
  }
}

:${String(HEALTH_PORT)} {
  respond /healthz "ok" 200
  respond 404
}
`;

/** The image's `node` user, which owns /opt/app. */
const MAINTAINERR_UID = 1000;

export function createMaintainerrDeployment(chart: Chart) {
  // Not a LinuxServer.io image: it declares `USER node` and never reads
  // PUID/PGID. fsGroup keeps the existing config claim writable by that group.
  const deployment = new Deployment(chart, "maintainerr", {
    replicas: 1,
    podMetadata: { labels: { app: "maintainerr" } },
    strategy: DeploymentStrategy.recreate(),
    securityContext: { fsGroup: MAINTAINERR_UID },
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "The entrypoint rewrites the UI's base path in /opt/app/ui in place",
      },
    },
  });

  const config = new ZfsNvmeVolume(chart, "maintainerr-pvc", {
    storage: Size.gibibytes(8),
  });

  deployment.addContainer(
    withCommonProps({
      image: `ghcr.io/maintainerr/maintainerr:${versions["maintainerr/maintainerr"]}`,
      portNumber: MAINTAINERR_PORT,
      // The shared Service advertises a ready endpoint only when both the
      // application and the gateway answer their kubelet checks.
      readiness: Probe.fromHttpGet("/", { port: MAINTAINERR_PORT }),
      securityContext: {
        ...restrictedContainer(MAINTAINERR_UID),
        readOnlyRootFilesystem: false,
      },
      volumeMounts: [
        {
          path: "/opt/data",
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "maintainerr-volume",
            config.claim,
          ),
        },
      ],
      resources: {
        cpu: {
          request: Cpu.millis(50),
          limit: Cpu.millis(1000),
        },
        memory: {
          request: Size.mebibytes(256),
          limit: Size.mebibytes(512),
        },
      },
    }),
  );
  deployment.addContainer(
    withCommonProps({
      name: "authenticated-gateway",
      image: firstPartyImageRecipe("caddy-s3proxy"),
      command: ["/bin/sh", "-c"],
      args: [
        'printf "%s" "$CADDY_CONFIG" > /tmp/Caddyfile && exec caddy run --config /tmp/Caddyfile --adapter caddyfile',
      ],
      ports: [
        { name: "gateway", number: GATEWAY_PORT },
        { name: "health", number: HEALTH_PORT },
      ],
      envVariables: {
        CADDY_CONFIG: EnvValue.fromValue(MAINTAINERR_GATEWAY_CONFIG),
        OPERATOR_LOGIN: EnvValue.fromValue(EXPERIMENTS_OPERATOR_LOGIN),
      },
      volumeMounts: [
        {
          path: "/tmp",
          volume: Volume.fromEmptyDir(
            chart,
            "maintainerr-gateway-tmp",
            "gateway-tmp",
          ),
        },
      ],
      ...authenticatedGatewayContainerDefaults(),
      ...httpProbes(HEALTH_PORT, { live: "/healthz", ready: "/healthz" }),
    }),
  );
  setRevisionHistoryLimit(deployment);

  const service = new Service(chart, "maintainerr-service", {
    selector: deployment,
    ports: [
      { name: "worker", port: MAINTAINERR_PORT },
      { name: "gateway", port: GATEWAY_PORT },
      { name: "health", port: HEALTH_PORT },
    ],
  });

  new TailscaleIngress(chart, INGRESS_ID, {
    service,
    port: GATEWAY_PORT,
    probePort: HEALTH_PORT,
    probePath: "/healthz",
    host: tailnetService("maintainerr"),
    proxyClass: "medium",
  });

  new KubeNetworkPolicy(chart, "maintainerr-ingress-netpol", {
    metadata: { name: "maintainerr-ingress-netpol" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [
            {
              ...nsPeer("tailscale"),
              podSelector: {
                matchLabels: {
                  "tailscale.com/managed": "true",
                  "tailscale.com/parent-resource-type": "ingress",
                  "tailscale.com/parent-resource-ns": "media",
                  "tailscale.com/parent-resource": `media-${INGRESS_ID}-ingress`,
                },
              },
            },
          ],
          ports: [tcp(GATEWAY_PORT)],
        },
        {
          from: [
            { podSelector: { matchLabels: { component: "media-network" } } },
          ],
          ports: [tcp(MAINTAINERR_PORT)],
        },
        blackboxProbeIngressRule(HEALTH_PORT),
      ],
    },
  });

  new KubeNetworkPolicy(chart, "maintainerr-egress-netpol", {
    metadata: { name: "maintainerr-egress-netpol" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Egress"],
      egress: mediaAppEgress(),
    },
  });
}
