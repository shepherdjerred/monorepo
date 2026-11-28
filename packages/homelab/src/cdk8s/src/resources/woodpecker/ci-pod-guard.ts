import { ApiObject, type Chart } from "cdk8s";
import {
  ARGOCD_SYNC_WAVE_ANNOTATION,
  APPLICATION_SYNC_WAVES,
} from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import { CI_NODE_HOSTNAME } from "@shepherdjerred/homelab/cdk8s/src/misc/nodes.ts";
import {
  BATCH_PRIORITY,
  CI_STEP_PRIORITY,
} from "@shepherdjerred/homelab/cdk8s/src/misc/priority-classes.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";
import {
  WOODPECKER_WORKSPACE_GOLDEN_CLAIM,
  WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM,
} from "./caches.ts";
import { WOODPECKER_TASK_LABEL } from "./pod-labels.ts";
import { createRamScratchPolicy } from "./ram-scratch-policy.ts";
import { createWorkspaceClonePolicy } from "./workspace-clone-policy.ts";
import { createWorkspaceRoutePolicy } from "./workspace-route.ts";

/** Resources every CI container must declare, as a request and a limit. */
export const CI_BOUNDED_RESOURCES = [
  "cpu",
  "memory",
  "ephemeral-storage",
] as const;

export const CI_POD_GUARD_POLICY = "woodpecker-ci-pod-guard.sjer.red";
const GOLDEN_STEP = "maintenance-workspace-golden";
const GOLDEN_RAM_STEP = "maintenance-workspace-golden-ram";

/** Only a main manual maintenance step in `stepKeys` may mount `claim`. */
function mainMaintenanceOnly(
  claim: string,
  stepKeys: readonly string[],
): string {
  const keys = stepKeys.map((key) => `'${key}'`).join(", ");
  return `!has(object.spec.volumes) || !object.spec.volumes.exists(v, has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == '${claim}') || (has(object.metadata.labels) && 'ci.sjer.red/step-key' in object.metadata.labels && object.metadata.labels['ci.sjer.red/step-key'] in [${keys}] && has(object.metadata.annotations) && 'ci.sjer.red/branch' in object.metadata.annotations && object.metadata.annotations['ci.sjer.red/branch'] == 'main' && 'ci.sjer.red/event' in object.metadata.annotations && object.metadata.annotations['ci.sjer.red/event'] == 'manual')`;
}

function allContainersBounded(field: "containers" | "initContainers"): string {
  const resources = `[${CI_BOUNDED_RESOURCES.map((name) => `'${name}'`).join(", ")}]`;
  const bounded = `object.spec.${field}.all(c, has(c.resources) && has(c.resources.requests) && has(c.resources.limits) && ${resources}.all(r, r in c.resources.requests && r in c.resources.limits))`;
  return field === "containers"
    ? bounded
    : `!has(object.spec.initContainers) || ${bounded}`;
}

/**
 * Fail-closed admission for pods in the CI namespace.
 *
 * Nothing about a CI pod's shape is enforced by the layer that creates it:
 * placement and priority come from the Woodpecker agent's pod defaults,
 * requests from the configuration extension and the namespace LimitRange.
 * Each of those can regress on its own, and the failure it produces -- CI
 * pods on the production node, or pods Kueue and the scheduler cannot see --
 * is the July 2026 freeze again. This policy turns any such regression into a
 * rejected pod, which fails a step loudly.
 *
 * Validation runs after mutation, so it sees the LimitRange defaults. It
 * checks CREATE only: Kueue's own update to ungate a pod only adds to it.
 */
export function createWoodpeckerCiPodGuard(chart: Chart): void {
  createWorkspaceSeedPolicy(chart);
  new ApiObject(chart, "woodpecker-ci-pod-guard-policy", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: {
      name: CI_POD_GUARD_POLICY,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionPolicy,
      },
    },
    spec: {
      failurePolicy: "Fail",
      matchConstraints: {
        namespaceSelector: {
          matchLabels: {
            "kubernetes.io/metadata.name": WOODPECKER_CI_NAMESPACE,
          },
        },
        resourceRules: [
          {
            apiGroups: [""],
            apiVersions: ["v1"],
            operations: ["CREATE"],
            resources: ["pods"],
          },
        ],
      },
      validations: [
        {
          expression:
            "!has(object.spec.volumes) || !object.spec.volumes.exists(v, has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == 'woodpecker-format-main') || (has(object.metadata.labels) && 'ci.sjer.red/step-key' in object.metadata.labels && object.metadata.labels['ci.sjer.red/step-key'] == 'verify' && has(object.metadata.annotations) && 'ci.sjer.red/branch' in object.metadata.annotations && object.metadata.annotations['ci.sjer.red/branch'] == 'main' && 'ci.sjer.red/event' in object.metadata.annotations && object.metadata.annotations['ci.sjer.red/event'] in ['push', 'manual'])",
          message:
            "Main formatter results may only be mounted by owner main verification",
          reason: "Forbidden",
        },
        {
          // Every new workspace clones the golden checkout, so only the
          // verified-main maintenance publisher may write it, and the RAM
          // golden seed, which copies it into the RAM pool.
          expression: mainMaintenanceOnly(WOODPECKER_WORKSPACE_GOLDEN_CLAIM, [
            GOLDEN_STEP,
            GOLDEN_RAM_STEP,
          ]),
          message:
            "The golden workspace may only be mounted by its main maintenance publisher",
          reason: "Forbidden",
        },
        {
          // Every RAM workspace clones the RAM golden; only its seed writes it.
          expression: mainMaintenanceOnly(
            WOODPECKER_WORKSPACE_GOLDEN_RAM_CLAIM,
            [GOLDEN_RAM_STEP],
          ),
          message:
            "The RAM golden workspace may only be mounted by its main maintenance seed",
          reason: "Forbidden",
        },
        {
          expression: `has(object.spec.nodeSelector) && 'kubernetes.io/hostname' in object.spec.nodeSelector && object.spec.nodeSelector['kubernetes.io/hostname'] == '${CI_NODE_HOSTNAME}'`,
          message: `CI pods must select the CI node (kubernetes.io/hostname: ${CI_NODE_HOSTNAME})`,
          reason: "Forbidden",
        },
        {
          // Woodpecker's own pods are batch work: `ci-step`, the lowest class,
          // which only the RAM workspace pool may preempt. `batch-low` is
          // accepted while the agents move to it, since this policy and the
          // agents sync as separate applications. The maintenance worker is a
          // long-running service and keeps the default priority.
          expression: `!has(object.metadata.labels) || !('${WOODPECKER_TASK_LABEL}' in object.metadata.labels) || (has(object.spec.priorityClassName) && object.spec.priorityClassName in ['${CI_STEP_PRIORITY}', '${BATCH_PRIORITY}'])`,
          message: `Woodpecker CI pods must run at priority class ${CI_STEP_PRIORITY} (or ${BATCH_PRIORITY} while the agents move)`,
          reason: "Forbidden",
        },
        {
          expression: allContainersBounded("containers"),
          message:
            "Every CI container must request and limit cpu, memory, and ephemeral-storage",
          reason: "Forbidden",
        },
        {
          expression: allContainersBounded("initContainers"),
          message:
            "Every CI init container must request and limit cpu, memory, and ephemeral-storage",
          reason: "Forbidden",
        },
      ],
    },
  });

  new ApiObject(chart, "woodpecker-ci-pod-guard-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: {
      name: CI_POD_GUARD_POLICY,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionBinding,
      },
    },
    spec: {
      policyName: CI_POD_GUARD_POLICY,
      validationActions: ["Deny"],
    },
  });
  createRamScratchPolicy(chart);
  createWorkspaceClonePolicy(chart);
  createWorkspaceRoutePolicy(chart);
}

/** Keep the CSI mount RW for ZFS; only container bind mounts become RO. */
const readerMounts = (field: "containers" | "initContainers") =>
  `object.spec.${field}.filter(c, has(c.volumeMounts)).map(c, Object.spec.${field}{name: c.name, volumeMounts: c.volumeMounts.filter(m, m.name in variables.seedVolumes).map(m, Object.spec.${field}.volumeMounts{name: m.name, mountPath: m.mountPath, readOnly: true})})`;
function createWorkspaceSeedPolicy(chart: Chart): void {
  const name = "woodpecker-workspace-seeds.sjer.red";
  new ApiObject(chart, "woodpecker-workspace-seeds-policy", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "MutatingAdmissionPolicy",
    metadata: {
      name,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionPolicy,
      },
    },
    spec: {
      failurePolicy: "Fail",
      reinvocationPolicy: "IfNeeded",
      matchConstraints: {
        namespaceSelector: {
          matchLabels: {
            "kubernetes.io/metadata.name": WOODPECKER_CI_NAMESPACE,
          },
        },
        resourceRules: [
          {
            apiGroups: [""],
            apiVersions: ["v1"],
            operations: ["CREATE"],
            resources: ["pods"],
          },
        ],
      },
      matchConditions: [
        {
          name: "seed-reader",
          expression:
            "has(object.spec.volumes) && object.spec.volumes.exists(v, has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == 'woodpecker-workspace-seeds') && !(has(object.metadata.labels) && 'ci.sjer.red/step-key' in object.metadata.labels && object.metadata.labels['ci.sjer.red/step-key'] in ['maintenance-workspace-seeds', 'workspace-seed-browser'] && has(object.metadata.annotations) && 'ci.sjer.red/branch' in object.metadata.annotations && object.metadata.annotations['ci.sjer.red/branch'] == 'main' && 'ci.sjer.red/event' in object.metadata.annotations && object.metadata.annotations['ci.sjer.red/event'] == 'manual')",
        },
      ],
      variables: [
        {
          name: "seedVolumes",
          expression:
            "object.spec.volumes.filter(v, has(v.persistentVolumeClaim) && v.persistentVolumeClaim.claimName == 'woodpecker-workspace-seeds').map(v, v.name)",
        },
      ],
      mutations: [
        {
          patchType: "ApplyConfiguration",
          applyConfiguration: {
            expression: `Object{spec: Object.spec{containers: ${readerMounts("containers")}, initContainers: has(object.spec.initContainers) ? ${readerMounts("initContainers")} : []}}`,
          },
        },
      ],
    },
  });
  new ApiObject(chart, "woodpecker-workspace-seeds-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "MutatingAdmissionPolicyBinding",
    metadata: {
      name,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionBinding,
      },
    },
    spec: { policyName: name },
  });
}
