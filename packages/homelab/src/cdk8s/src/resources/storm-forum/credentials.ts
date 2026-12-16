import type { Chart } from "cdk8s";
import { KubeNamespace } from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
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
  const secret = onePasswordSecret(chart, "credentials", input.secretItemId, {
    name: "storm-forum-secrets",
  });
  const observer =
    input.observationItemId === undefined
      ? undefined
      : onePasswordSecret(chart, "delivery-observer", input.observationItemId, {
          name: "storm-forum-delivery-observer",
        });
  const minecraftLink =
    input.namespace === "storm-forum"
      ? onePasswordSecret(
          chart,
          "minecraft-link-credentials",
          FORUM_MINECRAFT_LINK_ITEM,
          { name: "storm-forum-minecraft" },
        )
      : undefined;
  return { secret, observer, minecraftLink };
}
