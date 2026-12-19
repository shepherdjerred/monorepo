import { ApiObject, JsonPatch } from "cdk8s";
import type { Deployment } from "cdk8s-plus-31";

/**
 * Isolates a Deployment's pods in a Linux user namespace (`hostUsers: false`,
 * GA in Kubernetes v1.36) so container UIDs map to unprivileged host UIDs.
 *
 * Requires `user.max_user_namespaces > 0` on the target node (`128` on
 * `torvalds`; `liskov` intentionally keeps `0` for CI isolation) and is
 * incompatible with hostNetwork/hostPID/hostIPC.
 */
export function applyUserNamespaces(deployment: Deployment): void {
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/hostUsers", false),
  );
}
