import type { CiImages } from "#src/images.ts";
import { JOIN_SITE_ARCHIVES } from "#src/pipeline/lanes/site-archive-handoff.ts";
import type { CiStep } from "#src/pipeline/model.ts";
import { LIGHT_TIER } from "#src/pipeline/tiers.ts";
import {
  DELIVERY_ARCHIVE_KEYS,
  GITHUB_DOWNLOAD,
  HANDOFF_KEYS,
  grant,
} from "#src/pipeline/lanes/tofu.ts";
import {
  DOCKERHUB_READ,
  DOCKERHUB_READ_LOGIN,
} from "#src/pipeline/lanes/registry.ts";

/** Reconciles main's committed catalog into Delivery before artifact publication. */
export function catalogReconcileSteps(images: CiImages): CiStep[] {
  return [
    {
      key: "catalog-reconcile",
      label: "reconcile Delivery catalog",
      image: images.base,
      commands: [
        "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/root-scripts' --production",
        "bun --no-install scripts/ci/reconcile-delivery-catalog.ts",
      ],
      environment: {
        DELIVERY_URL: "http://delivery.delivery.svc.cluster.local:7353",
      },
      dependsOn: ["verify"],
      defaultBranchOnly: true,
      timeoutMinutes: 5,
      resources: LIGHT_TIER,
      secrets: [
        grant(
          "ci-delivery-credentials",
          "DELIVERY_PUBLISHER_TOKEN",
          "DELIVERY_API_TOKEN",
        ),
      ],
    },
  ];
}

/** Registration does not wait for this pipeline's verdict; Temporal qualifies it. */
export function deliveryPublicationSteps(
  images: CiImages,
  enabled: boolean,
  staticArchives = false,
): CiStep[] {
  if (!enabled) return [];
  return [
    {
      key: "delivery-publish",
      label: "register Delivery artifacts",
      image: images.base,
      commands: [
        "ci/scripts/bun-install.sh --frozen-lockfile --filter '@shepherdjerred/root-scripts' --filter homelab --production",
        ...(staticArchives ? [JOIN_SITE_ARCHIVES] : []),
        DOCKERHUB_READ_LOGIN,
        `bun --no-install scripts/ci/publish-delivery.ts${staticArchives ? " --static-archives" : ""}`,
      ],
      environment: {
        DELIVERY_URL: "http://delivery.delivery.svc.cluster.local:7353",
      },
      dependsOn: [
        "verify",
        "catalog-reconcile",
        "images",
        "helm-push",
        "tofu-archives",
        "npm-package-archives",
        ...(staticArchives ? ["sites", "scout-site-archives"] : []),
      ],
      defaultBranchOnly: true,
      timeoutMinutes: 5,
      resources: LIGHT_TIER,
      secrets: [
        GITHUB_DOWNLOAD,
        ...HANDOFF_KEYS,
        DOCKERHUB_READ,
        grant("ci-chartmuseum-basic-auth", "username", "CHARTMUSEUM_USERNAME"),
        grant("ci-chartmuseum-basic-auth", "password", "CHARTMUSEUM_PASSWORD"),
        grant(
          "ci-delivery-credentials",
          "DELIVERY_PUBLISHER_TOKEN",
          "DELIVERY_API_TOKEN",
        ),
        // GitHub source acquisitions store their commit tarballs in the
        // immutable artifact bucket.
        ...DELIVERY_ARCHIVE_KEYS,
      ],
    },
  ];
}
