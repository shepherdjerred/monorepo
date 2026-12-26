import { Size } from "cdk8s";
import { type ContainerProps, Cpu } from "cdk8s-plus-31";
import { withCommonProps } from "@shepherdjerred/homelab/cdk8s/src/misc/common.ts";
import versions from "@shepherdjerred/homelab/cdk8s/src/versions.ts";

/**
 * A container that runs one bash script against the Kubernetes API with the
 * catalog's digest-pinned kubectl image.
 *
 * The image pin, the non-root read-only sandbox (the image's own uid 1001)
 * and the small fixed footprint are one decision for every such script, such
 * as the RAM workspace pool's route publisher (`resources/ci-ram-pool.ts`).
 * The pod still has to mount a ServiceAccount token and bind it the RBAC the
 * script needs; this only describes the container.
 */
export function kubectlScriptContainer(
  name: string,
  script: string,
): ContainerProps {
  return withCommonProps({
    name,
    image: `bitnamilegacy/kubectl:${versions["bitnamilegacy/kubectl"]}`,
    command: ["/bin/bash", "-c"],
    args: [script],
    securityContext: {
      user: 1001,
      group: 1001,
      ensureNonRoot: true,
      readOnlyRootFilesystem: true,
    },
    resources: {
      // Each loop starts several kubectl processes at once. A 100m limit
      // throttled that burst in 90% of the route publisher's periods.
      cpu: { request: Cpu.millis(10), limit: Cpu.millis(500) },
      memory: { request: Size.mebibytes(32), limit: Size.mebibytes(128) },
    },
  });
}

/** Where a script's kubectl finds its own ServiceAccount's credentials. */
export type KubectlApiClientPaths = {
  /** kubectl's discovery cache; the scripts' root filesystems are read-only. */
  readonly cacheDir: string;
  /** The kubeconfig the script writes before its first API call. */
  readonly kubeconfigPath: string;
  /** The mounted ServiceAccount token and cluster CA. */
  readonly serviceAccountDir: string;
};

export const PRODUCTION_KUBECTL_API_CLIENT: KubectlApiClientPaths = {
  cacheDir: "/tmp/kube-cache",
  kubeconfigPath: "/tmp/kubeconfig",
  serviceAccountDir: "/var/run/secrets/kubernetes.io/serviceaccount",
};

/**
 * A bash prelude defining `api`: kubectl against the pod's own
 * ServiceAccount, every call bounded by `requestTimeout`.
 *
 * kubectl uses the in-cluster configuration only while no client flag
 * overrides it, and `--request-timeout` is such an override: without a
 * kubeconfig, a bounded call dials localhost:8080 instead of the API server.
 * So the script first writes the in-cluster server, CA and token file as an
 * explicit kubeconfig. client-go rereads a rotated `tokenFile`.
 */
export function kubectlApiClient(
  paths: KubectlApiClientPaths,
  requestTimeout: string,
): string {
  return `
api_host="$KUBERNETES_SERVICE_HOST"
if [[ "$api_host" == *:* ]]; then api_host="[$api_host]"; fi
cat > "${paths.kubeconfigPath}" <<KUBECONFIG
apiVersion: v1
kind: Config
clusters:
  - name: in-cluster
    cluster:
      server: https://$api_host:$KUBERNETES_SERVICE_PORT
      certificate-authority: ${paths.serviceAccountDir}/ca.crt
users:
  - name: service-account
    user:
      tokenFile: ${paths.serviceAccountDir}/token
contexts:
  - name: in-cluster
    context:
      cluster: in-cluster
      user: service-account
current-context: in-cluster
KUBECONFIG

api() {
  kubectl --kubeconfig="${paths.kubeconfigPath}" --cache-dir="${paths.cacheDir}" --request-timeout=${requestTimeout} "$@"
}`.trim();
}
