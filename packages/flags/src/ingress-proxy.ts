import {
  createProjectedKubernetesReader,
  createTrustedTailscaleProxyAddresses as createSharedTrustedTailscaleProxyAddresses,
  type KubernetesReader,
  type ReportRepeatingFailure,
  type TailscaleIngressIdentity,
} from "@shepherdjerred/console-server";

/** Fixed operator-owned human ingress; verified independently on each human request. */
export const FLAGS_TAILSCALE_INGRESS = {
  namespace: "flags",
  name: "flags-flags-ingress-ingress",
  proxyNamespace: "tailscale",
  serviceName: "flags",
  port: 7360,
  host: "flags",
  directory: "/var/run/flags-ingress",
  parentLabels: {
    "tailscale.com/managed": "true",
    "tailscale.com/parent-resource-type": "ingress",
    "tailscale.com/parent-resource-ns": "flags",
    "tailscale.com/parent-resource": "flags-flags-ingress-ingress",
  },
} as const;

/** Lazy projected, read-only identity. Health, evaluation, and bearer requests never load Kubernetes credentials. */
export function createProjectedFlagsKubernetesReader(
  directory: string = FLAGS_TAILSCALE_INGRESS.directory,
  bound?: number,
  service = "flags",
): KubernetesReader {
  return createProjectedKubernetesReader({
    directory,
    service,
    bound,
  });
}

/** Fence the current Ingress UID, owner chain, and ready proxy Pod IP twice for each human request. */
export function createTrustedTailscaleProxyAddresses(
  identity: TailscaleIngressIdentity,
  read: KubernetesReader = createProjectedFlagsKubernetesReader(
    identity.directory,
    undefined,
    identity.serviceName,
  ),
  reportFailure?: ReportRepeatingFailure,
): () => Promise<readonly string[]> {
  return createSharedTrustedTailscaleProxyAddresses(identity, {
    read,
    reportFailure,
    service: identity.serviceName,
  });
}

export function createFlagsTrustedProxyAddresses(
  read?: KubernetesReader,
  reportFailure?: ReportRepeatingFailure,
): () => Promise<readonly string[]> {
  return createTrustedTailscaleProxyAddresses(
    FLAGS_TAILSCALE_INGRESS,
    read,
    reportFailure,
  );
}
