import {
  Cpu,
  DeploymentStrategy,
  EmptyDirMedium,
  EnvValue,
  type PersistentVolumeClaim,
  Probe,
  Protocol,
  SeccompProfileType,
  Secret,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import { ApiObject, Duration, JsonPatch, Size } from "cdk8s";
import {
  setRevisionHistoryLimit,
  createBurstDeployment,
  withCommonProps,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import {
  KubeNetworkPolicy,
  Quantity,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  homeLanPeer,
  publicAddressPeer,
  tcp,
  udp,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { httpProbes } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/kubelet-probes.ts";

export function createPlexDeployment(
  chart: Chart,
  claims: {
    tv: PersistentVolumeClaim;
    movies: PersistentVolumeClaim;
  },
) {
  const GID = 1000;

  // OnePassword item for Plex token
  const plexSecrets = onePasswordSecret(
    chart,
    "plex-secrets",
    "xov5k65uwjmm3nfhc7udwmvhny",
  );

  const deployment = createBurstDeployment(chart, "plex", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    securityContext: {
      fsGroup: GID,
    },
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/run-as-non-root":
          "Plex requires root for media library permissions",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "Plex requires writable filesystem for transcoding cache",
      },
    },
  });

  const localPathVolume = new ZfsNvmeVolume(chart, "plex-pvc", {
    storage: Size.gibibytes(64),
  });

  deployment.addContainer(
    withCommonProps({
      resources: {
        // Reserve the measured p95 working set (2.7Gi over 7d, 2026-10-31);
        // share spare RAM for transcoding bursts. The 7d max reached 14.9Gi
        // and the 16Gi limit OOM-killed Plex, so the limit has headroom.
        memory: { request: Size.mebibytes(2816), limit: Size.gibibytes(20) },
      },
      image: `plexinc/pms-docker:${versions["plexinc/pms-docker"]}`,
      envVariables: {
        // Comma-separated list of URLs Plex advertises to clients as Direct
        // Connection options (written to `customConnections` in Preferences.xml).
        // - LAN URL: torvalds eno1 IP, served via the pod's hostPort:32400.
        //   Lets LAN clients (e.g. Apple TV) bypass Plex Relay's 2 Mbps cap.
        // - Tailscale URL: for tailnet-attached remote clients.
        ADVERTISE_IP: EnvValue.fromValue(
          `http://192.168.1.81:32400,${tailnetService("plex").origin}`,
        ),
      },
      // https://support.plex.tv/articles/201543147-what-network-ports-do-i-need-to-allow-through-my-firewall/
      ports: [
        {
          name: "port-32400-web",
          number: 32_400,
          hostIp: "0.0.0.0",
          hostPort: 32_400,
          protocol: Protocol.TCP,
        },
        {
          name: "port-1900-dlna",
          number: 1900,
          hostPort: 1900,
          protocol: Protocol.UDP,
        },
        {
          // bonjour
          name: "port-5353",
          number: 5353,
          hostPort: 5353,
          protocol: Protocol.UDP,
        },
        {
          // companion
          name: "port-3005",
          number: 3005,
          hostPort: 3005,
          protocol: Protocol.TCP,
        },
        {
          name: "port-8324-roku",
          number: 8324,
          hostPort: 8324,
          protocol: Protocol.TCP,
        },
        {
          name: "port-32469-dlna",
          number: 32_469,
          hostPort: 32_469,
          protocol: Protocol.TCP,
        },
        {
          name: "port-32410-gdm",
          number: 32_410,
          hostPort: 32_410,
          protocol: Protocol.UDP,
        },
        {
          name: "port-32412-gdm",
          number: 32_412,
          hostPort: 32_412,
          protocol: Protocol.UDP,
        },
        {
          name: "port-32413-gdm",
          number: 32_413,
          hostPort: 32_413,
          protocol: Protocol.UDP,
        },
        {
          name: "port-32414-gdm",
          number: 32_414,
          hostPort: 32_414,
          protocol: Protocol.UDP,
        },
      ],
      // `/identity` is Plex's unauthenticated identity endpoint. Plex can spend
      // minutes migrating its library database after an upgrade before it
      // listens, so startup allows fifteen.
      ...httpProbes(32_400, {
        live: "/identity",
        ready: "/identity",
        startup: { failureThreshold: 90, periodSeconds: 10 },
      }),
      // GPU access comes from the gpu.intel.com/i915 device plugin (injects
      // /dev/dri), not from privileged. Verified live: with privileged:false the
      // pod stays Ready and /dev/dri/renderD128 is present + readable, so HW
      // transcode is unaffected. (Dropping privileged disables libusb tuner/DVR
      // probing, which this instance does not use.)
      securityContext: {
        allowPrivilegeEscalation: false,
        privileged: false,
        // Plex runs as root for media-library permissions + a writable rootfs.
        ensureNonRoot: false,
        readOnlyRootFilesystem: false,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      volumeMounts: [
        {
          path: "/config",
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "plex-volume",
            localPathVolume.claim,
          ),
        },
        {
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "plex-tv-hdd-volume",
            claims.tv,
          ),
          path: "/data/tv",
        },
        {
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "plex-movies-hdd-volume",
            claims.movies,
          ),
          path: "/data/movies",
        },
        {
          volume: Volume.fromEmptyDir(
            chart,
            "plex-shm-mount",
            "plex-shm-mount",
            {
              medium: EmptyDirMedium.MEMORY,
              sizeLimit: Size.gibibytes(8),
            },
          ),
          path: "/transcode",
        },
      ],
    }),
  );

  // Add Prometheus exporter for Plex metrics
  deployment.addContainer(
    withCommonProps({
      resources: {
        cpu: { request: Cpu.millis(10) },
        memory: { request: Size.mebibytes(32) },
      },
      name: "plex-exporter",
      image: `ghcr.io/jsclayton/prometheus-plex-exporter:${versions["jsclayton/prometheus-plex-exporter"]}`,
      ports: [{ number: 9000, name: "metrics" }],
      readiness: Probe.fromHttpGet("/metrics", {
        port: 9000,
        periodSeconds: Duration.seconds(15),
        timeoutSeconds: Duration.seconds(5),
        failureThreshold: 3,
      }),
      securityContext: {
        ensureNonRoot: true,
        readOnlyRootFilesystem: true,
        user: 65_534, // nobody user
        group: 65_534,
        seccompProfile: { type: SeccompProfileType.RUNTIME_DEFAULT },
      },
      envVariables: {
        PLEX_SERVER: EnvValue.fromValue("http://localhost:32400"),
        PLEX_TOKEN: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(chart, "plex-token", plexSecrets.name),
          key: "password",
        }),
        PLEX_LOG_LEVEL: EnvValue.fromValue("info"),
      },
    }),
  );

  setRevisionHistoryLimit(deployment);

  const service = new Service(chart, "plex-service", {
    selector: deployment,
    metadata: {
      labels: {
        app: "plex",
      },
    },
    ports: [{ port: 32_400 }],
  });

  new Service(chart, "plex-metrics-service", {
    selector: deployment,
    metadata: {
      labels: {
        app: "plex",
      },
    },
    ports: [{ port: 9000, name: "metrics" }],
  });

  // "/" requires X-Plex-Token (401); /identity is Plex's unauthenticated
  // health/identity endpoint. Both registrations below share the same
  // backend probe, so probePath must be identical at both call sites.
  new TailscaleIngress(chart, "plex-tailscale-ingress", {
    service,
    host: tailnetService("plex"),
    proxyClass: "medium",
    probePath: "/identity",
  });

  createCloudflareTunnelBinding(chart, "plex-cf-tunnel", {
    serviceName: service.name,
    port: 32_400,
    probePath: "/identity",
    publicProbePath: "/identity",
  });

  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add(
      "/spec/template/spec/containers/0/resources/limits/gpu.intel.com~1i915",
      Quantity.fromNumber(1),
    ),
  );

  // Plex publishes its client ports as hostPorts, and a hostPort keeps the
  // client's address, so LAN players and discovery arrive from the LAN rather
  // than from a pod. `media-ingress-policy` admits only namespaces; this adds
  // the LAN for the Plex pod alone, on exactly the published ports, and the
  // public internet on 32400 alone: the router forwards WAN 32400 to this
  // hostPort (`asuswrt_port_forward.plex`) for Remote Access. Without it Plex
  // reports "Not Reachable" and remote players fall back to the Relay.
  new KubeNetworkPolicy(chart, "plex-lan-ingress-policy", {
    metadata: { name: "plex-lan-ingress-policy" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Ingress"],
      ingress: [
        {
          from: [homeLanPeer()],
          ports: [
            // Web and API, companion, Roku companion, DLNA.
            ...[32_400, 3005, 8324, 32_469].map((port) => tcp(port)),
            // DLNA discovery, Bonjour, GDM discovery.
            udp(1900),
            udp(5353),
            udp(32_410),
            udp(32_412, 32_414),
          ],
        },
        { from: [publicAddressPeer()], ports: [tcp(32_400)] },
      ],
    },
  });

  // Outbound traffic for Plex: cluster DNS, intra-namespace media peers,
  // direct home LAN players/discovery (`192.168.1.0/24`), and public internet
  // endpoints (plex.tv, metadata agents, webhooks, remote access, and Plex
  // Relay). Excludes cluster RFC 1918 ranges and Tailscale CGNAT.
  new KubeNetworkPolicy(chart, "plex-egress-policy", {
    metadata: { name: "plex-egress-policy" },
    spec: {
      podSelector: { matchLabels: deployment.matchLabels },
      policyTypes: ["Egress"],
      egress: [
        dnsEgressRule(),
        { to: [{ podSelector: {} }] },
        { to: [homeLanPeer()] },
        {
          to: [publicAddressPeer()],
          ports: [
            tcp(443),
            tcp(80),
            tcp(32_400),
            tcp(8443),
            { port: tcp(32_401).port, endPort: 32_499, protocol: "TCP" },
          ],
        },
      ],
    },
  });

  // Create ServiceMonitor for Prometheus to scrape Plex metrics
  createServiceMonitor(chart, { name: "plex", interval: "60s" });
  return {
    service,
    tokenSecret: Secret.fromSecretName(
      chart,
      "plex-artwork-token",
      plexSecrets.name,
    ),
  };
}
