import type { Chart } from "cdk8s";
import { platformModel } from "homelab/src/platform-model.ts";
import { ClusterTunnel } from "@shepherdjerred/homelab/cdk8s/src/cdk8s-types/cfargotunnel.ts";
import { CLOUDFLARE_TUNNEL_SECRET_NAME } from "@shepherdjerred/homelab/cdk8s/src/misc/cloudflare-tunnel.ts";
import { HOMELAB_CA_BUNDLE_VOLUME_SOURCE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/platform/cluster-pki.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

const ORIGIN_CA_VOLUME = "homelab-origin-ca";

/**
 * The operator renders the cloudflared Deployment itself and strategic-merges
 * this patch into it. It pins cloudflared to the catalog (otherwise the
 * operator uses the 2025.4.0 default baked into its CRD) and keeps the edge
 * on IPv4: cloudflared 2026.4.0 changed the `--edge-ip-version` default from
 * `4` to `auto`, and the pod network is IPv4-only.
 */
export const CLOUDFLARED_DEPLOY_PATCH = JSON.stringify({
  spec: {
    template: {
      spec: {
        // Prepare trust before a route uses it. The connector serves other
        // origins and can start even when trust-manager is still reconciling.
        volumes: [
          {
            name: ORIGIN_CA_VOLUME,
            configMap: {
              ...HOMELAB_CA_BUNDLE_VOLUME_SOURCE.configMap,
              optional: true,
            },
          },
        ],
        containers: [
          {
            name: "cloudflared",
            image: `cloudflare/cloudflared:${versions["cloudflare/cloudflared"]}`,
            env: [{ name: "TUNNEL_EDGE_IP_VERSION", value: "4" }],
            volumeMounts: [
              {
                name: ORIGIN_CA_VOLUME,
                mountPath: "/etc/cloudflared/certs",
                readOnly: true,
              },
            ],
          },
        ],
      },
    },
  },
});

export function createCloudflareTunnelCRD(chart: Chart) {
  // Create ClusterTunnel CRD (cluster-scoped, accessible from all namespaces)
  // This will automatically:
  // 1. Create a Cloudflare Tunnel named "homelab-k8s"
  // 2. Deploy cloudflared pods
  //
  // Note: For ClusterTunnel, the cloudflare-operator looks for the API token secret
  // in the cloudflare-operator-system namespace (where the operator runs).
  // The secret is created by cloudflare-operator.ts via 1Password.
  new ClusterTunnel(chart, "cloudflare-tunnel-crd", {
    metadata: {
      name: platformModel.cloudflareTunnel.name,
    },
    spec: {
      cloudflare: {
        // newTunnel mode: operator owns the credential lifecycle, so the
        // CLOUDFLARE_TUNNEL_CREDENTIAL_* key-name overrides don't apply.
        secret: CLOUDFLARE_TUNNEL_SECRET_NAME,
        accountId: "48948ed6cd40d73e34d27f0cc10e595f",
        domain: "sjer.red",
      },
      newTunnel: {
        name: "homelab-k8s",
      },
      deployPatch: CLOUDFLARED_DEPLOY_PATCH,
    },
  });
}
