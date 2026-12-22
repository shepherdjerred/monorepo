import type { App } from "cdk8s";
import { Chart } from "cdk8s";
import { PersistentVolumeClaim, Secret } from "cdk8s-plus-31";
import { closeActivationGate } from "@shepherdjerred/homelab/cdk8s/src/misc/first-party/activation.ts";
import { createUnifiedMediaApplication } from "@shepherdjerred/homelab/cdk8s/src/resources/media/application/index.ts";
import { mediaImageReference } from "@shepherdjerred/homelab/cdk8s/src/resources/media/application/image.ts";

/**
 * Render `media-app` active so `tailnetService("media")` and its blackbox
 * probe stay rendered while `Application/media-app` and `media/prod` are
 * wired in PR 2 (nothing deploys `media-app` until then).
 */
export const MEDIA_APP_ACTIVE = true;

/** Unified Media application (API, Temporal activity workers, PostgreSQL). */
export function createMediaAppChart(
  app: App,
  applicationImage?: string,
  active = MEDIA_APP_ACTIVE,
) {
  const chart = new Chart(app, "media-app", {
    namespace: "media",
    disableResourceNameHashes: true,
  });
  const image = mediaImageReference(applicationImage);
  if (!active || image === undefined) return closeActivationGate(chart);
  createUnifiedMediaApplication(chart, {
    image,
    claims: {
      movies: PersistentVolumeClaim.fromClaimName(
        chart,
        "plex-movies-hdd-pvc",
        "plex-movies-hdd-pvc",
      ),
      tv: PersistentVolumeClaim.fromClaimName(
        chart,
        "plex-tv-hdd-pvc",
        "plex-tv-hdd-pvc",
      ),
      downloads: PersistentVolumeClaim.fromClaimName(
        chart,
        "qbittorrent-hdd-pvc",
        "qbittorrent-hdd-pvc",
      ),
    },
    plex: {
      serviceName: "media-plex-service",
      tokenSecret: Secret.fromSecretName(
        chart,
        "plex-artwork-token",
        "media-plex-secrets",
      ),
    },
  });
  return chart;
}
