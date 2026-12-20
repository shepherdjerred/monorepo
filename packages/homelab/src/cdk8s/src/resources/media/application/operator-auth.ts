import { ApiObject, type Chart, JsonPatch } from "cdk8s";
import { type Deployment, ServiceAccount } from "cdk8s-plus-31";
import {
  KubeClusterRole,
  KubeClusterRoleBinding,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";

const VOLUME_NAME = "media-token-review";
const REVIEWER_ACCOUNT = "media-api";

export function createMediaOperatorAccounts(chart: Chart): ServiceAccount {
  // The operator account is an identity for Media, with no Kubernetes grants.
  new ServiceAccount(chart, "media-operator-account", {
    metadata: { name: "media-operator" },
    automountToken: false,
  });
  return new ServiceAccount(chart, "media-api-account", {
    metadata: { name: REVIEWER_ACCOUNT },
    automountToken: false,
  });
}

/** TokenReview is cluster-scoped, so the platform chart owns this grant. */
export function createMediaTokenReviewGrant(chart: Chart): void {
  const role = new KubeClusterRole(chart, "media-token-review-role", {
    metadata: { name: VOLUME_NAME, namespace: "" },
    rules: [
      {
        apiGroups: ["authentication.k8s.io"],
        resources: ["tokenreviews"],
        verbs: ["create"],
      },
    ],
  });
  new KubeClusterRoleBinding(chart, "media-token-review-binding", {
    metadata: { name: VOLUME_NAME, namespace: "" },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "ClusterRole",
      name: role.name,
    },
    subjects: [
      { kind: "ServiceAccount", name: REVIEWER_ACCOUNT, namespace: "media" },
    ],
  });
}

/** Only the API server container reviews tokens. The database migration has no mount. */
export function attachMediaTokenReviewVolume(deployment: Deployment): void {
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/volumes/-", {
      name: VOLUME_NAME,
      projected: {
        defaultMode: 0o440,
        sources: [
          { serviceAccountToken: { path: "token", expirationSeconds: 600 } },
          {
            configMap: {
              name: "kube-root-ca.crt",
              items: [{ key: "ca.crt", path: "ca.crt" }],
            },
          },
        ],
      },
    }),
    JsonPatch.add("/spec/template/spec/containers/0/volumeMounts/-", {
      name: VOLUME_NAME,
      mountPath: "/var/run/media-token-review",
      readOnly: true,
    }),
  );
}
