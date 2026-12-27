import { ApiObject, type Chart } from "cdk8s";
import {
  ARGOCD_SYNC_WAVE_ANNOTATION,
  APPLICATION_SYNC_WAVES,
} from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import { createArgoCdApplicationAdmissionPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/argocd-application-admission.ts";
import { createPvcBackupAdmissionPolicies } from "@shepherdjerred/homelab/cdk8s/src/resources/pvc-backup-admission.ts";
import { createRequestOvercommitPolicy } from "@shepherdjerred/homelab/cdk8s/src/resources/cluster-baseline/request-overcommit.ts";
import { createWoodpeckerCiPodGuard } from "@shepherdjerred/homelab/cdk8s/src/resources/woodpecker/ci-pod-guard.ts";

export const REQUIRE_IMAGE_DIGESTS_POLICY = "require-image-digests.sjer.red";

const IMAGE_DIGEST_REGEX = "^.+@sha256:[a-f0-9]{64}$";
type PodContainerField =
  | "containers"
  | "initContainers"
  | "ephemeralContainers";

function containerListCheck(
  field: PodContainerField,
  predicate: string,
): string {
  const check = `object.spec.${field}.all(c, ${predicate})`;
  return field === "containers"
    ? check
    : `!has(object.spec.${field}) || ${check}`;
}

/**
 * Enforces immutable `@sha256:<64-hex>` image digests and bans `:latest@` across
 * all containers, initContainers, and ephemeralContainers on pod admission.
 *
 * Excludes `kube-system` (already Sigstore-verified by Talos), static mirror
 * pods, and terminating pods.
 */
export function createRequireImageDigestsPolicy(chart: Chart): void {
  const fields: readonly PodContainerField[] = [
    "containers",
    "initContainers",
    "ephemeralContainers",
  ];
  const allPinned = fields
    .map((field) =>
      containerListCheck(field, `c.image.matches('${IMAGE_DIGEST_REGEX}')`),
    )
    .join(" && ");
  const noneLatest = fields
    .map((field) => containerListCheck(field, "!c.image.contains(':latest@')"))
    .join(" && ");

  new ApiObject(chart, "require-image-digests-policy", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: {
      name: REQUIRE_IMAGE_DIGESTS_POLICY,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionPolicy,
      },
    },
    spec: {
      failurePolicy: "Fail",
      matchConstraints: {
        matchPolicy: "Equivalent",
        namespaceSelector: {
          matchExpressions: [
            {
              key: "kubernetes.io/metadata.name",
              operator: "NotIn",
              values: ["kube-system"],
            },
          ],
        },
        resourceRules: [
          {
            apiGroups: [""],
            apiVersions: ["v1"],
            operations: ["CREATE", "UPDATE"],
            resources: ["pods", "pods/ephemeralcontainers"],
            scope: "Namespaced",
          },
        ],
      },
      matchConditions: [
        {
          name: "not-mirror-pod",
          expression:
            "!has(object.metadata.annotations) || !('kubernetes.io/config.mirror' in object.metadata.annotations)",
        },
        {
          name: "not-terminating",
          expression: "!has(object.metadata.deletionTimestamp)",
        },
      ],
      validations: [
        {
          expression: allPinned,
          message:
            "all container, initContainer, and ephemeralContainer images must be pinned with an immutable @sha256:<64-hex> digest",
          reason: "Invalid",
        },
        {
          expression: noneLatest,
          message:
            "container, initContainer, and ephemeralContainer images must not use the mutable :latest tag",
          reason: "Invalid",
        },
      ],
    },
  });

  new ApiObject(chart, "require-image-digests-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: {
      name: REQUIRE_IMAGE_DIGESTS_POLICY,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionBinding,
      },
    },
    spec: {
      policyName: REQUIRE_IMAGE_DIGESTS_POLICY,
      // Phase 1: emit audit events and API warnings without blocking pod creation.
      // Phase 2 flips this to ["Deny"] once live cluster audit confirms zero
      // operator-spawned pod warnings.
      validationActions: ["Audit", "Warn"],
    },
  });
}

/** Cluster-wide admission policies and bindings, in the root chart's order. */
export function createClusterAdmission(chart: Chart): void {
  createArgoCdApplicationAdmissionPolicies(chart);
  createPvcBackupAdmissionPolicies(chart);
  createWoodpeckerCiPodGuard(chart);
  createRequestOvercommitPolicy(chart);
  createRequireImageDigestsPolicy(chart);
}
