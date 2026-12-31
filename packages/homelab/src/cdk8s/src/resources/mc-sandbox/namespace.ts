import type { Chart } from "cdk8s";
import { Namespace } from "cdk8s-plus-31";
import {
  KubeSecret,
  KubeServiceAccount,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { dockerHubPullSecretName } from "@shepherdjerred/homelab/cdk8s/src/dockerhub-pull-secrets.ts";
import { onePasswordSecret } from "@shepherdjerred/homelab/cdk8s/src/misc/onepassword-vault.ts";
import { KUEUE_MANAGED_NAMESPACE_LABEL } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/ci-namespace.ts";
import { transitionRendering } from "@shepherdjerred/homelab/cdk8s/src/release-configuration.ts";
import {
  MC_HARNESS_SERVICE_ACCOUNT,
  MC_HARNESS_TOKEN_ANCHOR,
  MC_SANDBOX_NAMESPACE,
} from "@shepherdjerred/homelab/cdk8s/src/resources/mc-sandbox/constants.ts";

export function createMcSandboxNamespace(
  chart: Chart,
  transition: boolean = transitionRendering(),
): void {
  new Namespace(chart, "mc-sandbox-namespace", {
    metadata: {
      name: MC_SANDBOX_NAMESPACE,
      labels: {
        // Paper runs as uid 1000 with no capabilities, so the strictest
        // profile fits (the Storm image passes it in its boot check).
        "pod-security.kubernetes.io/enforce": "restricted",
        "pod-security.kubernetes.io/audit": "restricted",
        "pod-security.kubernetes.io/warn": "restricted",
        // Under transition rendering Kueue's pod integration admits every
        // sandbox pod through the CI node's `woodpecker` ClusterQueue.
        ...(transition ? { [KUEUE_MANAGED_NAMESPACE_LABEL]: "true" } : {}),
      },
    },
  });

  // The identity the operator's daemon impersonates
  // (`kubectl --as=system:serviceaccount:mc-sandbox:mc-harness`). Nothing runs
  // as it in-cluster, so no pod gets its token.
  new KubeServiceAccount(chart, "mc-harness-sa", {
    metadata: {
      name: MC_HARNESS_SERVICE_ACCOUNT,
      namespace: MC_SANDBOX_NAMESPACE,
    },
    automountServiceAccountToken: false,
  });

  // A host without admin credentials (jobs) authenticates as the account with
  // an expiring TokenRequest token instead. The token is bound to this Secret's
  // UID, so deleting the Secret revokes it before it expires. The Secret holds
  // nothing: no long-lived token is ever stored in the cluster.
  new KubeSecret(chart, "mc-harness-token-anchor", {
    metadata: {
      name: MC_HARNESS_TOKEN_ANCHOR,
      namespace: MC_SANDBOX_NAMESPACE,
    },
    type: "Opaque",
  });

  // Sandbox pods name no service account; they never need the API either.
  // Their private images are selected at runtime, outside static image scanning.
  onePasswordSecret(
    chart,
    "mc-sandbox-registry-reader",
    "ngzmppq52zm7sii6ato2mv3sbi",
    {
      name: dockerHubPullSecretName(MC_SANDBOX_NAMESPACE),
      namespace: MC_SANDBOX_NAMESPACE,
      type: "kubernetes.io/dockerconfigjson",
    },
  );
  new KubeServiceAccount(chart, "mc-sandbox-default-sa", {
    metadata: { name: "default", namespace: MC_SANDBOX_NAMESPACE },
    automountServiceAccountToken: false,
    imagePullSecrets: [{ name: dockerHubPullSecretName(MC_SANDBOX_NAMESPACE) }],
  });
}
