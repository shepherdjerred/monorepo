import {
  createProjectedKubernetesReader,
  createTrustedTailscaleProxyAddresses,
  type KubernetesReader,
  type ReportRepeatingFailure,
} from "@shepherdjerred/console-server";

/** Fixed operator-owned human ingress; verified independently on each human request. */
export const FEEDS_TAILSCALE_INGRESS = {
  namespace: "feeds",
  name: "feeds-feeds-ingress-ingress",
  proxyNamespace: "tailscale",
  serviceName: "feeds",
  port: 7430,
  host: "feeds",
  directory: "/var/run/feeds-ingress",
  parentLabels: {
    "tailscale.com/managed": "true",
    "tailscale.com/parent-resource-type": "ingress",
    "tailscale.com/parent-resource-ns": "feeds",
    "tailscale.com/parent-resource": "feeds-feeds-ingress-ingress",
  },
} as const;

/** Lazy projected, read-only identity. Health, reader, and bearer requests never load Kubernetes credentials. */
export function createProjectedFeedsKubernetesReader(
  directory: string = FEEDS_TAILSCALE_INGRESS.directory,
  bound?: number,
): KubernetesReader {
  return createProjectedKubernetesReader({
    directory,
    service: "feeds",
    bound,
  });
}

/** Fence the current Ingress UID, owner chain, and ready proxy Pod IP twice for each human request. */
export function createFeedsTrustedProxyAddresses(
  read: KubernetesReader = createProjectedFeedsKubernetesReader(),
  reportFailure?: ReportRepeatingFailure,
): () => Promise<readonly string[]> {
  return createTrustedTailscaleProxyAddresses(FEEDS_TAILSCALE_INGRESS, {
    read,
    reportFailure,
    service: "feeds",
  });
}
