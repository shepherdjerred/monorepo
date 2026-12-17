import type { Chart } from "cdk8s";
import { tailnetService } from "homelab/src/platform-model.ts";
import { Duration, Size } from "cdk8s";
import {
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  FsGroupChangePolicy,
  Probe,
  Protocol,
  Service,
  Volume,
} from "cdk8s-plus-31";
import {
  withCommonProps,
  setRevisionHistoryLimit,
  restrictedContainer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { httpProbes } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/kubelet-probes.ts";
import { homelabCaBundleVolume } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import { HOMELAB_CA_BUNDLE_FILE } from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { MAIL_SMTP_ENDPOINT } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/endpoint.ts";
import { mediaAppEgress } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/media-app-egress.ts";

const SEERR_PORT = 5055;
const SEERR_SMTP_CA_MOUNT_PATH = "/etc/seerr/smtp-ca";
const SEERR_SMTP_CA_FILE = `${SEERR_SMTP_CA_MOUNT_PATH}/${HOMELAB_CA_BUNDLE_FILE}`;
// Node reads NODE_EXTRA_CA_CERTS once, at process start. The container copies
// the bundle here before starting Seerr, and the liveness probe fails once the
// mounted bundle no longer matches that copy, so kubelet restarts the
// container and Node loads the current roots. This covers every bundle
// change: a root generation added or retired in Git, or a root cert-manager
// re-signed.
const SEERR_LOADED_CA_FILE = "/tmp/homelab-ca-loaded.crt";
// The image's own entrypoint (ghcr.io/seerr-team/seerr: WORKDIR /app, CMD npm start).
const SEERR_START = `cp ${SEERR_SMTP_CA_FILE} ${SEERR_LOADED_CA_FILE} && exec npm start`;
const SEERR_LIVENESS = `cmp -s ${SEERR_SMTP_CA_FILE} ${SEERR_LOADED_CA_FILE} && wget -q -T 5 -O /dev/null http://127.0.0.1:${String(SEERR_PORT)}/api/v1/settings/public`;

export function createSeerrDeployment(chart: Chart) {
  const deployment = new Deployment(chart, "seerr", {
    metadata: {
      annotations: {
        // One-time replacement intent: the liveness probe handler moved from
        // httpGet to exec (#5617), which a patch cannot apply. Removed once the
        // media release carrying it has synced (INC-137). Config lives on the
        // separate seerr-pvc claim, which a Deployment replace does not touch.
        "argocd.argoproj.io/sync-options": "Force=true,Replace=true",
      },
    },
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    securityContext: {
      user: 1000,
      group: 1000,
      fsGroup: 1000,
      fsGroupChangePolicy: FsGroupChangePolicy.ON_ROOT_MISMATCH,
      ensureNonRoot: true,
    },
  });

  const localPathVolume = new ZfsNvmeVolume(chart, "seerr-pvc", {
    storage: Size.gibibytes(8),
  });
  const smtpCaVolume = homelabCaBundleVolume(
    chart,
    "seerr-homelab-ca-volume",
    "smtp-ca",
  );

  deployment.addContainer(
    withCommonProps({
      image: `ghcr.io/seerr-team/seerr:${versions["seerr-team/seerr"]}`,
      command: ["/bin/sh", "-c", SEERR_START],
      ports: [{ number: SEERR_PORT, name: "http", protocol: Protocol.TCP }],
      envVariables: {
        LOG_LEVEL: EnvValue.fromValue("info"),
        NODE_EXTRA_CA_CERTS: EnvValue.fromValue(SEERR_LOADED_CA_FILE),
      },
      securityContext: {
        ...restrictedContainer(1000),
        readOnlyRootFilesystem: false,
      },
      volumeMounts: [
        {
          path: "/app/config",
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "seerr-config-volume",
            localPathVolume.claim,
          ),
        },
        {
          path: SEERR_SMTP_CA_MOUNT_PATH,
          volume: smtpCaVolume,
          readOnly: true,
        },
      ],
      resources: {
        cpu: {
          request: Cpu.millis(50),
          limit: Cpu.millis(1000),
        },
        memory: {
          request: Size.mebibytes(256),
          limit: Size.mebibytes(768),
        },
      },
      ...httpProbes(SEERR_PORT, {
        live: "/api/v1/settings/public",
        ready: "/api/v1/settings/public",
        startup: { failureThreshold: 30, periodSeconds: 10 },
      }),
      // The HTTP liveness check plus "the roots Node loaded are still the
      // bundle's"; see SEERR_LOADED_CA_FILE.
      liveness: Probe.fromCommand(["/bin/sh", "-c", SEERR_LIVENESS], {
        periodSeconds: Duration.seconds(30),
        failureThreshold: 3,
        timeoutSeconds: Duration.seconds(10),
      }),
    }),
  );

  setRevisionHistoryLimit(deployment);

  const service = new Service(chart, "seerr-service", {
    selector: deployment,
    ports: [{ port: SEERR_PORT }],
  });

  new TailscaleIngress(chart, "seerr-tailscale-ingress", {
    service,
    host: tailnetService("seerr"),
  });

  createCloudflareTunnelBinding(chart, "seerr-cf-tunnel", {
    serviceName: service.name,
    port: SEERR_PORT,
  });

  new KubeNetworkPolicy(chart, "seerr-egress-netpol", {
    metadata: { name: "seerr-egress-netpol" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Egress"],
      egress: mediaAppEgress([
        // Email notifications, configured in Seerr's own settings, go to the
        // outbound mail broker's SMTP listener.
        {
          to: [MAIL_SMTP_ENDPOINT.peer()],
          ports: [MAIL_SMTP_ENDPOINT.tcp()],
        },
      ]),
    },
  });
}
