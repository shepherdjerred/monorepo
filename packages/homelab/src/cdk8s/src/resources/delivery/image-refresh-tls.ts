import type { Chart } from "cdk8s";
import { EnvValue, Secret, Volume } from "cdk8s-plus-31";
import { createHomelabIssuedCertificate } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cert-manager.ts";

export const IMAGE_REFRESH_TLS_HOST =
  "delivery-attestation.delivery.svc.cluster.local";
export const IMAGE_REFRESH_TLS_PORT = 7354;
export const IMAGE_REFRESH_TLS_DIRECTORY = "/etc/delivery/image-refresh-tls";
export const IMAGE_REFRESH_TLS_SECRET = "delivery-image-refresh-tls";

/** A server-authenticated endpoint for projected job tokens. */
export function createDeliveryImageRefreshTls(chart: Chart) {
  createHomelabIssuedCertificate(chart, "image-refresh-tls-certificate", {
    name: IMAGE_REFRESH_TLS_SECRET,
    namespace: "delivery",
    secretName: IMAGE_REFRESH_TLS_SECRET,
    commonName: IMAGE_REFRESH_TLS_HOST,
    dnsNames: [IMAGE_REFRESH_TLS_HOST],
    annotations: { "argocd.argoproj.io/sync-wave": "-1" },
  });
  const volume = Volume.fromSecret(
    chart,
    "image-refresh-tls-volume",
    Secret.fromSecretName(
      chart,
      "image-refresh-tls-secret",
      IMAGE_REFRESH_TLS_SECRET,
    ),
    { name: "image-refresh-tls" },
  );
  return {
    mount: { path: IMAGE_REFRESH_TLS_DIRECTORY, volume, readOnly: true },
    environment: {
      DELIVERY_IMAGE_REFRESH_TLS_DIR: EnvValue.fromValue(
        IMAGE_REFRESH_TLS_DIRECTORY,
      ),
    },
  };
}
