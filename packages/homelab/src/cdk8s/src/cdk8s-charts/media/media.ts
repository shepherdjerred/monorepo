import type { App } from "cdk8s";
import { Chart, Size } from "cdk8s";
import { ZfsSataVolume } from "@shepherdjerred/homelab/cdk8s/src/misc/storage/zfs-sata-volume.ts";
import { createBazarrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/bazarr.ts";
import { createTautulliDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/media/tautulli.ts";
import { createMediaRestoreNamespace } from "@shepherdjerred/homelab/cdk8s/src/resources/media/restore.ts";
import { createPlexDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/media/plex.ts";
import { createRadarrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/radarr.ts";
import { createSeerrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/seerr.ts";
import { createQBitTorrentDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/qbittorrent.ts";
import { createSonarrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/sonarr.ts";
import { createProwlarrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/prowlarr.ts";
import { createMaintainerrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/maintainerr.ts";
import { createRecyclarrDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/recyclarr.ts";
import { createWhisperbridgeDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/torrents/whisperbridge.ts";
import { createStreambotDeployment } from "@shepherdjerred/homelab/cdk8s/src/resources/streambot/streambot.ts";
import { STREAMBOT_WEB_PUBLIC_ORIGIN } from "@shepherdjerred/homelab/cdk8s/src/resources/streambot/web.ts";
import { createCloudflareTunnelBinding } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { createUnifiedMediaApplication } from "@shepherdjerred/homelab/cdk8s/src/resources/media/application/index.ts";
import { mediaImageReference } from "@shepherdjerred/homelab/cdk8s/src/resources/media/application/image.ts";
import { MEDIA_APPLICATION_LABEL } from "@shepherdjerred/homelab/cdk8s/src/resources/media/application/environment.ts";
import { KubeNetworkPolicy } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import {
  blackboxExporterPeer,
  nsPeer,
  prometheusIngressRule,
  tcp,
  tailscaleIngressRule,
  cloudflareTunnelIngressRule,
  intraNamespaceRule,
} from "@shepherdjerred/homelab/cdk8s/src/misc/network-policies.ts";

/**
 * Legacy media web/API ports exposed via Tailscale Ingress (and probed by
 * blackbox-exporter): Bazarr (6767), Tautulli (8181), Plex (32400), Radarr
 * (7878), Seerr (5055), qBittorrent/Streambot Web (8080), Sonarr (8989),
 * Prowlarr (9696), Maintainerr (6246).
 */
const MEDIA_TAILSCALE_PORTS = [
  6767, 8181, 32_400, 7878, 5055, 8080, 8989, 9696, 6246,
] as const;

/** Public media endpoints routed through Cloudflare Tunnel (Plex, Seerr, Streambot Web). */
const MEDIA_CLOUDFLARE_PORTS = [32_400, 5055, 8080] as const;

/** Prometheus exporter / metrics ports in the legacy media namespace (Plex, qBittorrent, Streambot). */
const MEDIA_METRICS_PORTS = [9000, 17_871, 9466] as const;

export async function createMediaChart(app: App, applicationImage?: string) {
  const mediaImage = mediaImageReference(applicationImage);
  const chart = new Chart(app, "media", {
    namespace: "media",
    disableResourceNameHashes: true,
  });

  createMediaRestoreNamespace(chart);

  // Shared volumes for media stack
  const tvVolume = new ZfsSataVolume(chart, "plex-tv-hdd-pvc", {
    storage: Size.tebibytes(6),
  });
  const downloadsVolume = new ZfsSataVolume(chart, "qbittorrent-hdd-pvc", {
    storage: Size.tebibytes(2),
  });
  // 8 TiB, up from 6: steadily growing library hit 77% with a 21–64 day
  // projection to full (PVCProjectedFullWithin14Days, 2026-08-28). tv and
  // downloads stay as-is — the qbittorrent projection was a download-burst
  // artifact, not trend.
  const moviesVolume = new ZfsSataVolume(chart, "plex-movies-hdd-pvc", {
    storage: Size.tebibytes(8),
  });
  // Media services that share volumes
  createBazarrDeployment(chart, {
    tv: tvVolume.claim,
    movies: moviesVolume.claim,
  });
  createTautulliDeployment(chart);
  const plex = createPlexDeployment(chart, {
    tv: tvVolume.claim,
    movies: moviesVolume.claim,
  });
  createRadarrDeployment(chart, {
    movies: moviesVolume.claim,
    downloads: downloadsVolume.claim,
  });
  createSeerrDeployment(chart);
  createQBitTorrentDeployment(chart, {
    downloads: downloadsVolume.claim,
  });
  createSonarrDeployment(chart, {
    tv: tvVolume.claim,
    downloads: downloadsVolume.claim,
  });
  createProwlarrDeployment(chart);
  createMaintainerrDeployment(chart);
  await createRecyclarrDeployment(chart);
  createWhisperbridgeDeployment(chart);

  // streambot (packages/streambot) lives here so it can read-only mount the movies/tv libraries.
  createStreambotDeployment(
    chart,
    {
      movies: moviesVolume.claim,
      tv: tvVolume.claim,
    },
    { publicOrigin: STREAMBOT_WEB_PUBLIC_ORIGIN, plex },
  );
  createCloudflareTunnelBinding(chart, "streambot-web-cf-tunnel", {
    serviceName: "streambot-web",
    port: 8080,
    probePath: "/readyz",
    publicProbePath: "/readyz",
  });

  if (mediaImage !== undefined)
    createUnifiedMediaApplication(chart, {
      image: mediaImage,
      claims: {
        movies: moviesVolume.claim,
        tv: tvVolume.claim,
        downloads: downloadsVolume.claim,
      },
      plex: { serviceName: plex.service.name, tokenSecret: plex.tokenSecret },
    });

  // NetworkPolicy: Default deny ingress from outside namespace
  // Allows Tailscale, Cloudflare tunnel, intra-namespace, and Prometheus
  new KubeNetworkPolicy(chart, "media-ingress-policy", {
    metadata: { name: "media-ingress-policy" },
    spec: {
      // New application pods and its PostgreSQL receive their own narrower rules.
      podSelector: {
        matchExpressions: [
          { key: MEDIA_APPLICATION_LABEL, operator: "DoesNotExist" },
          {
            key: "cluster-name",
            operator: "NotIn",
            values: ["media-postgresql"],
          },
        ],
      },
      policyTypes: ["Ingress"],
      ingress: [
        // Allow from Tailscale (private access) on published media UI/API ports
        tailscaleIngressRule(MEDIA_TAILSCALE_PORTS),
        // Allow from Cloudflare tunnel (public access for Plex, Seerr, Streambot)
        cloudflareTunnelIngressRule(MEDIA_CLOUDFLARE_PORTS),
        // Allow all intra-namespace communication
        // Media services are highly interconnected: sonarr<->radarr<->prowlarr<->qbittorrent<->bazarr<->plex<->seerr<->maintainerr
        intraNamespaceRule(),
        // Allow Prometheus scraping on explicit exporter/metrics ports
        prometheusIngressRule(MEDIA_METRICS_PORTS),
        // Allow blackbox-exporter in-cluster probes on published UI/API ports
        {
          from: [blackboxExporterPeer()],
          ports: MEDIA_TAILSCALE_PORTS.map((port) => tcp(port)),
        },
        {
          // Kometa runs in the Woodpecker-owned Temporal maintenance worker and
          // only needs Plex's HTTP API.
          from: [
            {
              ...nsPeer("woodpecker-ci"),
              podSelector: {
                matchLabels: { app: "temporal-maintenance-worker" },
              },
            },
          ],
          ports: [tcp(32_400)],
        },
      ],
    },
  });
}
