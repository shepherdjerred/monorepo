import { ApiObject, Chart, JsonPatch } from "cdk8s";
import type { Deployment } from "cdk8s-plus-31";
import {
  KubeClusterRole,
  KubeClusterRoleBinding,
  KubeRole,
  KubeRoleBinding,
  KubeConfigMap,
} from "@shepherdjerred/homelab/cdk8s/generated/imports/k8s.ts";
import { DELIVERY_API_SERVICE_ACCOUNT } from "@shepherdjerred/ops-model/delivery-readers.ts";
import { IMAGE_REFRESH_NAMESPACE } from "@shepherdjerred/ops-model/image-refresh-job.ts";

/** A short-lived API-audience token for independent pod, Job and token verification. */
export function attachImageRefreshReader(deployment: Deployment) {
  const chart = Chart.of(deployment);
  const name = "delivery-image-refresh-reader";
  const subjects = [
    { kind: "ServiceAccount", ...DELIVERY_API_SERVICE_ACCOUNT },
  ];
  new KubeRole(chart, `${name}-role`, {
    metadata: { name, namespace: IMAGE_REFRESH_NAMESPACE },
    rules: [
      { apiGroups: [""], resources: ["pods"], verbs: ["get"] },
      { apiGroups: [""], resources: ["pods/log"], verbs: ["get"] },
      { apiGroups: ["batch"], resources: ["jobs"], verbs: ["get"] },
    ],
  });
  new KubeRoleBinding(chart, `${name}-binding`, {
    metadata: { name, namespace: IMAGE_REFRESH_NAMESPACE },
    roleRef: { apiGroup: "rbac.authorization.k8s.io", kind: "Role", name },
    subjects,
  });
  new KubeClusterRole(chart, `${name}-tokenreview-role`, {
    metadata: { name: `${name}-tokenreview`, namespace: "" },
    rules: [
      {
        apiGroups: ["authentication.k8s.io"],
        resources: ["tokenreviews"],
        verbs: ["create"],
      },
    ],
  });
  new KubeClusterRoleBinding(chart, `${name}-tokenreview-binding`, {
    metadata: { name: `${name}-tokenreview`, namespace: "" },
    roleRef: {
      apiGroup: "rbac.authorization.k8s.io",
      kind: "ClusterRole",
      name: `${name}-tokenreview`,
    },
    subjects,
  });
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/volumes/-", {
      name,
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
      name,
      mountPath: "/var/run/delivery-image-refresh-reader",
      readOnly: true,
    }),
  );
}

/** Install the reviewed exact verifier identity; caller must also use it in admission. */
export function attachImageRefreshRunnerTrust(
  deployment: Deployment,
  runnerImage: string,
) {
  if (
    !/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u.test(
      runnerImage,
    )
  )
    throw new Error("Image refresh requires an exact approved runner digest");
  const chart = Chart.of(deployment);
  const name = "delivery-image-refresh-runner";
  new KubeConfigMap(chart, name, {
    metadata: { name, namespace: "delivery" },
    data: { "runner-image": runnerImage },
  });
  // Delivery reads this file at startup, so a new approved digest must roll its pods.
  deployment.podMetadata.addAnnotation(
    "delivery.sjer.red/image-refresh-runner",
    runnerImage,
  );
  ApiObject.of(deployment).addJsonPatch(
    JsonPatch.add("/spec/template/spec/volumes/-", {
      name,
      configMap: {
        name,
        items: [{ key: "runner-image", path: "runner-image" }],
      },
    }),
    JsonPatch.add("/spec/template/spec/containers/0/volumeMounts/-", {
      name,
      mountPath: "/etc/delivery/image-refresh",
      readOnly: true,
    }),
  );
}
