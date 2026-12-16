import {
  ConfigMap,
  ContainerRestartPolicy,
  Cpu,
  Deployment,
  DeploymentStrategy,
  EnvValue,
  type PersistentVolumeClaim,
  Probe,
  SeccompProfileType,
  Secret,
  Service,
  Volume,
} from "cdk8s-plus-31";
import { tailnetService } from "homelab/src/platform-model.ts";
import type { Chart } from "cdk8s";
import { Duration, Size } from "cdk8s";
import { fileURLToPath } from "node:url";
import path from "node:path";
import { withCommonLinuxServerProps } from "@shepherdjerred/homelab/cdk8s/src/misc/linux-server.ts";
import {
  ROOT_SEED_INIT_SECURITY_CONTEXT,
  withCommonProps,
  setRevisionHistoryLimit,
} from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import { ZfsNvmeVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-nvme-volume.ts";
import { TailscaleIngress } from "@shepherdjerred/homelab/cdk8s/src/misc/tailscale.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";
import { createServiceMonitor } from "@shepherdjerred/homelab/cdk8s/src/misc/probes/service-monitor.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  dnsEgressRule,
  publicAddressPeer,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

const CURRENT_FILENAME = fileURLToPath(import.meta.url);
const CURRENT_DIRNAME = path.dirname(CURRENT_FILENAME);
const WIREGUARD_IPV4_ADDRESS = "10.154.174.240";
const WIREGUARD_IPV6_ADDRESS = "fd7d:76ee:e68f:a993:af57:e79c:b39d:9dde";

export function createQBitTorrentDeployment(
  chart: Chart,
  claims: {
    downloads: PersistentVolumeClaim;
  },
) {
  const item = onePasswordSecret(
    chart,
    "mullvad",
    "74rqjncejp7rpgelymnmul5ssm",
  );

  const qBitTorrentItem = onePasswordSecret(
    chart,
    "qbittorrent-item",
    "2bbw7oe6s5clygljwmeflwtovm",
  );

  const deployment = new Deployment(chart, "qbittorrent", {
    replicas: 1,
    strategy: DeploymentStrategy.recreate(),
    metadata: {
      annotations: {
        "ignore-check.kube-linter.io/privileged-container":
          "Gluetun VPN container requires privileged for network setup",
        "ignore-check.kube-linter.io/privilege-escalation-container":
          "Required when privileged is true",
        "ignore-check.kube-linter.io/run-as-non-root":
          "Gluetun and LinuxServer images require root",
        "ignore-check.kube-linter.io/no-read-only-root-fs":
          "VPN and torrent client require writable filesystem",
      },
    },
    podMetadata: {
      labels: { app: "qbittorrent" },
    },
  });

  const localPathVolume = new ZfsNvmeVolume(chart, "qbittorrent-pvc", {
    storage: Size.gibibytes(32),
  });

  // The qBittorrent config PVC, shared between the seed init container and the
  // main container so both mount the same `/config`.
  const configVolume = Volume.fromPersistentVolumeClaim(
    chart,
    "qbittorrent-volume",
    localPathVolume.claim,
  );

  // Config-as-code: the committed qBittorrent.conf is the source of truth.
  // - Fresh PVC (no live conf): seed it from the committed file.
  // - Existing PVC: assert the live conf still MATCHES the committed declaration
  //   (see check-config-drift.sh). Any drift on a managed key fails the init
  //   container so the operator must reconcile by committing the change — config
  //   drift is never silently tolerated.
  // Only keys we declare are enforced; keys qBittorrent writes on its own
  // ([WebUI] Password_PBKDF2, [Network] Cookies, ...) are ignored, so the guard never
  // false-positives on the app's runtime churn. A few engine-owned keys that DO
  // appear in the committed seed (Meta\MigrationVersion, bumped by the image on a
  // qBittorrent upgrade) are also excluded from enforcement so a version bump
  // can't crash-loop the pod — see the exclusion list in check-config-drift.sh.
  // The WebUI password hash is
  // deliberately NOT in the committed file — qBittorrent generates a temporary
  // password (logged) on a fresh start, which is then reset.
  const qbittorrentConfig = new ConfigMap(chart, "qbittorrent-config", {
    metadata: {
      // Keep this name stable. Delivery's media prune guard does not authorize
      // retiring this ConfigMap, so a rename blocks every media release. The
      // Recreate strategy stops the old pod first, and Argo applies ConfigMaps
      // before Deployments, so the new pod always starts on updated content.
      name: "qbittorrent-config",
    },
  });
  // addDirectory reads the committed dir synchronously at synth time and adds
  // each file as a ConfigMap key: "qBittorrent.conf" (the seed) and
  // "check-config-drift.sh" (the fail-on-drift guard). Both are mounted at /seed.
  qbittorrentConfig.addDirectory(
    path.join(CURRENT_DIRNAME, "..", "configs", "qbittorrent"),
  );
  const seedVolume = Volume.fromConfigMap(
    chart,
    "qbittorrent-config-volume",
    qbittorrentConfig,
  );

  // Runs as root so it can write to a fresh, root-owned PVC during disaster
  // recovery. Seeding (the cp) is conditional — seed-if-absent so a live conf
  // is never clobbered — but the ownership repair (chown -R) runs every
  // reconcile, idempotently: an existing PVC whose /config/qBittorrent is still
  // root:root (e.g. from a partial restore or an earlier seed attempt) gets
  // handed to the LinuxServer PUID/PGID (1000:1000) so qBittorrent can create
  // sibling log/lock/backup files there.
  deployment.addInitContainer({
    name: "qbittorrent-config-seed",
    image: `ghcr.io/linuxserver/qbittorrent:${versions["linuxserver/qbittorrent"]}`,
    command: [
      "/bin/sh",
      "-c",
      // `set -e` propagates the drift guard's non-zero exit so the init
      // container (and thus the pod) fails fast when the live conf has drifted
      // from the committed declaration.
      [
        "set -e",
        "mkdir -p /config/qBittorrent",
        // Stale single-instance lock cleanup. qBittorrent writes a lockfile
        // (PID + process name) and ipc-socket; a dirty kill (OOM, SIGKILL)
        // leaves them behind, and on the next start qbittorrent-nox reads the
        // stale PID, finds *some* live process matching it (container PID
        // namespaces are small and recycle constantly — including its own
        // s6-respawned siblings), concludes another instance is running, and
        // exits 0 silently. s6 respawns it every few seconds, the WebUI never
        // binds, and the k8s startup probe kills the container forever (138
        // restarts on 2026-07-11 before this was root-caused). Removing the
        // lock here is always safe: in a fresh pod no instance can pre-exist.
        "rm -f /config/qBittorrent/lockfile /config/qBittorrent/ipc-socket",
        "if [ ! -f /config/qBittorrent/qBittorrent.conf ]; then",
        "  cp /seed/qBittorrent.conf /config/qBittorrent/qBittorrent.conf",
        "else",
        "  sh /seed/check-config-drift.sh /seed/qBittorrent.conf /config/qBittorrent/qBittorrent.conf",
        "fi",
        "chown -R 1000:1000 /config/qBittorrent",
        "chmod 600 /config/qBittorrent/qBittorrent.conf",
      ].join("\n"),
    ],
    resources: {
      cpu: { request: Cpu.millis(10) },
      memory: { request: Size.mebibytes(16) },
    },
    securityContext: ROOT_SEED_INIT_SECURITY_CONTEXT,
    volumeMounts: [
      { path: "/config", volume: configVolume },
      { path: "/seed", volume: seedVolume },
    ],
  });

  // A restartable init container establishes the kill switch and tunnel
  // before qBittorrent starts, and stays up until qBittorrent has stopped.
  deployment.addInitContainer(
    withCommonProps({
      resources: {
        cpu: { request: Cpu.millis(25) },
        memory: { request: Size.mebibytes(64) },
      },
      name: "gluetun",
      image: `ghcr.io/qdm12/gluetun:${versions["qdm12/gluetun"]}`,
      restartPolicy: ContainerRestartPolicy.ALWAYS,
      startup: Probe.fromCommand(["/gluetun-entrypoint", "healthcheck"], {
        periodSeconds: Duration.seconds(5),
        timeoutSeconds: Duration.seconds(3),
        failureThreshold: 24,
      }),
      readiness: Probe.fromCommand(["/gluetun-entrypoint", "healthcheck"], {
        periodSeconds: Duration.seconds(30),
        timeoutSeconds: Duration.seconds(5),
        failureThreshold: 3,
      }),
      // TODO: replace this with capability to run as non-root
      // this is mostly required right now to setup the VPN
      securityContext: {
        privileged: true,
        allowPrivilegeEscalation: true,
        ensureNonRoot: false,
        readOnlyRootFilesystem: false,
      },
      envVariables: {
        DOT: EnvValue.fromValue("off"),
        VPN_INTERFACE: EnvValue.fromValue("wg0"),
        UPDATER_PERIOD: EnvValue.fromValue("24h"),
        VPN_SERVICE_PROVIDER: EnvValue.fromValue("airvpn"),
        VPN_TYPE: EnvValue.fromValue("wireguard"),
        SERVER_CITIES: EnvValue.fromValue("Vancouver"),
        WIREGUARD_PRIVATE_KEY: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(chart, "airvpn-private-key", item.name),
          key: "PRIVATE_KEY",
        }),
        WIREGUARD_PRESHARED_KEY: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(
            chart,
            "airvpn-preshared-key",
            item.name,
          ),
          key: "PRESHARED_KEY",
        }),
        WIREGUARD_ADDRESSES: EnvValue.fromValue(
          `${WIREGUARD_IPV4_ADDRESS}/32,${WIREGUARD_IPV6_ADDRESS}/128`,
        ),
        FIREWALL_VPN_INPUT_PORTS: EnvValue.fromValue("17826"),
      },
    }),
  );

  deployment.addContainer(
    withCommonLinuxServerProps({
      name: "qbittorrent",
      image: `ghcr.io/linuxserver/qbittorrent:${versions["linuxserver/qbittorrent"]}`,
      portNumber: 8080,
      // Generous startup window. NOTE (2026-07-11): the original rationale here
      // ("nox rechecks resume data before binding the WebUI") was WRONG —
      // qBittorrent 5.x loads resume data asynchronously and binds the WebUI in
      // seconds on a clean start. The 2026-07-11 crash loop that looked like
      // slow startup was actually the stale single-instance lockfile (see the
      // config-seed init container above): nox exited 0 immediately on every
      // spawn, so no probe window could ever have been long enough. The 15min
      // runway is kept purely as storm insurance: under CI-storm IO starvation
      // every start is slow, and a startup-probe SIGKILL mid-recovery is a
      // dirty shutdown that makes the next attempt slower (a
      // kill-during-recovery loop).
      startup: Probe.fromTcpSocket({
        port: 8080,
        periodSeconds: Duration.seconds(10),
        failureThreshold: 90,
      }),
      // qBittorrent's own WebUI listener is part of this pod's service
      // contract. Stop routing WebUI traffic when that local listener is
      // unavailable after startup. The metrics Service publishes unready
      // addresses separately so the healthy exporter can still expose
      // qbittorrent_up=0.
      readiness: Probe.fromTcpSocket({
        port: 8080,
        periodSeconds: Duration.seconds(10),
        failureThreshold: 3,
      }),
      resources: {
        // The request is anonymous memory, not working set: over 14 days
        // (2026-11-08) RSS peaked at 60Mi while torrent page cache grew until
        // the limit (cache p95 5.8Gi). That cache is reclaimable, so the limit
        // keeps it bounded and the request no longer reserves it.
        memory: {
          request: Size.mebibytes(256),
          limit: Size.gibibytes(6),
        },
        cpu: {
          request: Cpu.millis(200),
          limit: Cpu.millis(2000),
        },
      },
      // QBT_USERNAME/QBT_PASSWORD let hitandrun-share-limit.sh (mounted at
      // /scripts below, run via AutoRun\OnTorrentAdded — see qBittorrent.conf)
      // authenticate to the local WebUI API to set a per-torrent, size-computed
      // seeding-time limit that matches the tracker's Hit & Run requirement.
      envVariables: {
        QBT_USERNAME: EnvValue.fromValue("jerred"),
        QBT_PASSWORD: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(
            chart,
            "qbittorrent-hitandrun-password",
            qBitTorrentItem.name,
          ),
          key: "password",
        }),
      },
      volumeMounts: [
        {
          path: "/config",
          volume: configVolume,
        },
        {
          volume: Volume.fromPersistentVolumeClaim(
            chart,
            "qbittorrent-hdd-volume",
            claims.downloads,
          ),
          path: "/downloads",
        },
        // Same ConfigMap the init container seeds /config from (see
        // qbittorrentConfig.addDirectory above) — mounted again here so the
        // qbittorrent process itself can exec hitandrun-share-limit.sh.
        {
          path: "/scripts",
          volume: seedVolume,
        },
      ],
    }),
  );

  // Add Prometheus exporter for qBittorrent metrics
  deployment.addContainer(
    withCommonProps({
      resources: {
        cpu: { request: Cpu.millis(10) },
        memory: { request: Size.mebibytes(64) },
      },
      name: "qbittorrent-exporter",
      image: `ghcr.io/esanchezm/prometheus-qbittorrent-exporter:${versions["esanchezm/prometheus-qbittorrent-exporter"]}`,
      ports: [{ number: 17_871, name: "metrics" }],
      readiness: Probe.fromHttpGet("/metrics", {
        port: 17_871,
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
        QBITTORRENT_HOST: EnvValue.fromValue("localhost"),
        QBITTORRENT_PORT: EnvValue.fromValue("8080"),
        // Must match the qBittorrent WebUI username ([WebUI] Username in the
        // /config PVC), otherwise every scrape fails auth, reports
        // qbittorrent_up=0, and bans the pod's localhost IP for repeated bad logins.
        QBITTORRENT_USER: EnvValue.fromValue("jerred"),
        QBITTORRENT_PASS: EnvValue.fromSecretValue({
          secret: Secret.fromSecretName(
            chart,
            "qbittorrent-password",
            qBitTorrentItem.name,
          ),
          key: "password",
        }),
        EXPORTER_PORT: EnvValue.fromValue("17871"),
        EXPORTER_LOG_LEVEL: EnvValue.fromValue("INFO"),
      },
    }),
  );

  setRevisionHistoryLimit(deployment);

  const service = new Service(chart, "qbittorrent-service", {
    selector: deployment,
    // required to allow TailScale to expose the service
    metadata: {
      annotations: {
        "metallb.universe.tf/allow-shared-ip": "gluetun",
      },
      labels: {
        app: "qbittorrent",
      },
    },
    ports: [{ port: 8080 }],
  });

  new Service(chart, "qbittorrent-metrics-service", {
    selector: deployment,
    // qBittorrent readiness is pod-wide, but Prometheus must retain the
    // exporter endpoint when the WebUI is down so qbittorrent_up=0 remains
    // observable. The WebUI Service intentionally keeps the default readiness
    // gating behavior.
    publishNotReadyAddresses: true,
    metadata: {
      labels: {
        app: "qbittorrent",
      },
    },
    ports: [{ port: 17_871, name: "metrics" }],
  });

  new TailscaleIngress(chart, "qbittorrent-tailscale-ingress", {
    service,
    host: tailnetService("qbittorrent"),
  });

  // Outbound traffic for qBittorrent + gluetun: cluster DNS, intra-namespace
  // media peers, and public internet endpoints for AirVPN WireGuard tunnels
  // and gluetun server-list updates. Blocks RFC 1918 cluster/LAN and Tailscale
  // CGNAT (`100.64.0.0/10`) lateral egress.
  new KubeNetworkPolicy(chart, "qbittorrent-egress-policy", {
    metadata: { name: "qbittorrent-egress-policy" },
    spec: {
      podSelector: { matchLabels: { app: "qbittorrent" } },
      policyTypes: ["Egress"],
      egress: [
        dnsEgressRule(),
        { to: [{ podSelector: {} }] },
        { to: [publicAddressPeer()] },
      ],
    },
  });

  // Create ServiceMonitor for Prometheus to scrape qBittorrent metrics
  createServiceMonitor(chart, { name: "qbittorrent", interval: "60s" });
}
