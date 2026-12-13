import type { Chart } from "cdk8s";
import { OnePasswordItem } from "@shepherdjerred/homelab/cdk8s/generated/imports/onepassword.com.ts";
import { KubeNamespace } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { vaultItemPath } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { FORUM_MINECRAFT_LINK_ITEM } from "./minecraft-endpoint.ts";

export function createForumCredentials(
  chart: Chart,
  input: {
    namespace: string;
    secretItemId: string;
    observationItemId?: string;
  },
) {
  new KubeNamespace(chart, "namespace", {
    metadata: {
      name: input.namespace,
      labels: { "pod-security.kubernetes.io/enforce": "restricted" },
    },
  });
  const secret = new OnePasswordItem(chart, "credentials", {
    metadata: { name: "storm-forum-secrets" },
    spec: { itemPath: vaultItemPath(input.secretItemId) },
  });
  const observer =
    input.observationItemId === undefined
      ? undefined
      : new OnePasswordItem(chart, "delivery-observer", {
          metadata: { name: "storm-forum-delivery-observer" },
          spec: { itemPath: vaultItemPath(input.observationItemId) },
        });
  const minecraftLink =
    input.namespace === "storm-forum"
      ? new OnePasswordItem(chart, "minecraft-link-credentials", {
          metadata: { name: "storm-forum-minecraft" },
          spec: { itemPath: vaultItemPath(FORUM_MINECRAFT_LINK_ITEM) },
        })
      : undefined;
  return { secret, observer, minecraftLink };
}
