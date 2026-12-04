/**
 * Tailscale (Kubernetes InternalIP) addresses of the two cluster nodes, in a
 * dependency-free module so Kubernetes manifests and Temporal probes share one
 * source. `cdk8s/src/misc/nodes.ts` documents each node's role.
 */

/** torvalds: the control plane and production workload node. */
export const PROD_NODE_INTERNAL_IP = "100.102.88.88";

/** liskov: the CI-only worker node. */
export const CI_NODE_INTERNAL_IP = "100.65.153.102";
