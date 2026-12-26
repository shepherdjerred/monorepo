import type { Fetch } from "@shepherdjerred/ops-clients/http.ts";
import { KubernetesClient } from "@shepherdjerred/ops-clients/kubernetes.ts";

const SERVICE_ACCOUNT_DIR = "/var/run/secrets/kubernetes.io/serviceaccount";

/** Trusts the projected Kubernetes service-account CA and bounds every call. */
export function createServiceAccountFetch(
  serviceAccountDir: string,
  fallbackTimeoutMs = 30_000,
): Fetch {
  return async (input, init) => {
    const ca = await Bun.file(`${serviceAccountDir}/ca.crt`).text();
    const signal = init?.signal ?? AbortSignal.timeout(fallbackTimeoutMs);
    return await fetch(input, { ...init, signal, tls: { ca } });
  };
}

/** Trusts the cluster CA the pod's service account projects. */
export const clusterFetch: Fetch =
  createServiceAccountFetch(SERVICE_ACCOUNT_DIR);

/** Re-read per request so a rotated projected token is picked up. */
export async function serviceAccountToken(): Promise<string> {
  const token = await Bun.file(`${SERVICE_ACCOUNT_DIR}/token`).text();
  return token.trim();
}

/** The API server's address, or undefined outside a cluster. */
export function kubernetesBaseUrl(): string | undefined {
  const host = Bun.env["KUBERNETES_SERVICE_HOST"]?.trim() ?? "";
  const port = Bun.env["KUBERNETES_SERVICE_PORT"]?.trim() ?? "";
  return host === "" || port === "" ? undefined : `https://${host}:${port}`;
}

export function optionalKubernetes(): KubernetesClient | undefined {
  const baseUrl = kubernetesBaseUrl();
  return baseUrl === undefined
    ? undefined
    : new KubernetesClient({
        baseUrl,
        token: serviceAccountToken,
        fetch: clusterFetch,
      });
}

export function inClusterKubernetes(): KubernetesClient {
  const client = optionalKubernetes();
  if (client === undefined) {
    throw new Error(
      "KUBERNETES_SERVICE_HOST and KUBERNETES_SERVICE_PORT are required",
    );
  }
  return client;
}
