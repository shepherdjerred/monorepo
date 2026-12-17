import { ApiObject, type Chart } from "cdk8s";
import {
  MEDIA_RESTORE_NAMESPACE,
  PVC_BACKUP_POLICY,
  pvcBackupPolicyKey,
} from "@shepherdjerred/homelab/cdk8s/src/backup-policy/pvc-backup-policy.ts";
import {
  CI_RAM_WORKSPACE_STORAGE_CLASS,
  CI_WORKSPACE_STORAGE_CLASS,
  MC_CAPTURE_STORAGE_CLASS,
} from "@shepherdjerred/homelab/cdk8s/src/misc/storage/storage-classes.ts";
import { WOODPECKER_CI_NAMESPACE } from "@shepherdjerred/homelab/cdk8s/src/resources/argo-applications/ci/woodpecker-credentials.ts";

const INCLUDED_PVC_KEYS = PVC_BACKUP_POLICY.filter(
  (entry) => entry.backup === "enabled",
).map((entry) => pvcBackupPolicyKey(entry.namespace, entry.name));

const EXCLUDED_PVC_KEYS = PVC_BACKUP_POLICY.filter(
  (entry) => entry.backup === "disabled",
).map((entry) => pvcBackupPolicyKey(entry.namespace, entry.name));

function toCelList(values: readonly string[]): string {
  return `[${values.map((value) => JSON.stringify(value)).join(", ")}]`;
}

const POLICY_KEY_EXPRESSION =
  "object.metadata.namespace + '/' + object.metadata.name";
/**
 * Every storage class a Woodpecker workspace claim is created on or routed
 * to: the NVMe workspace class, and the RAM workspace class, which the
 * workspace route keeps a claim on when the RAM pool is ready.
 */
export const EPHEMERAL_CI_WORKSPACE_STORAGE_CLASSES = [
  CI_WORKSPACE_STORAGE_CLASS,
  CI_RAM_WORKSPACE_STORAGE_CLASS,
] as const;

/**
 * Per-workflow CI workspaces, excluded by what they are rather than by name.
 *
 * Woodpecker names each claim after the workflow's ULID, so no inventory can
 * list them. A claim on a workspace class in the CI namespace is disposable
 * by definition: each class deletes its volume with the claim.
 */
const EPHEMERAL_CI_WORKSPACE_EXPRESSION = `object.metadata.namespace == '${WOODPECKER_CI_NAMESPACE}' && has(object.spec.storageClassName) && object.spec.storageClassName in ${toCelList(EPHEMERAL_CI_WORKSPACE_STORAGE_CLASSES)}`;
const EPHEMERAL_MC_CAPTURE_EXPRESSION = `object.metadata.namespace == 'minecraft-tsmc' && object.metadata.name.startsWith('mc-capture-') && has(object.spec.storageClassName) && object.spec.storageClassName == '${MC_CAPTURE_STORAGE_CLASS}'`;
const INCLUDED_EXPRESSION = `${toCelList(INCLUDED_PVC_KEYS)}.exists(key, key == variables.policyKey)`;
const EXCLUDED_EXPRESSION = `${toCelList(EXCLUDED_PVC_KEYS)}.exists(key, key == variables.policyKey) || (${EPHEMERAL_CI_WORKSPACE_EXPRESSION}) || (${EPHEMERAL_MC_CAPTURE_EXPRESSION})`;
const EXPLICIT_LABELS_EXPRESSION =
  "has(object.metadata.labels) && 'velero.io/backup' in object.metadata.labels && 'velero.io/exclude-from-backup' in object.metadata.labels && ((object.metadata.labels['velero.io/backup'] == 'enabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'false') || (object.metadata.labels['velero.io/backup'] == 'disabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'true'))";
export const PVC_BACKUP_ADMISSION_POLICY_SYNC_WAVE = "-30";
export const PVC_BACKUP_ADMISSION_BINDING_SYNC_WAVE = "-29";

function admissionPolicyMetadata(
  name: string,
  wave: string,
): {
  name: string;
  annotations: Record<string, string>;
} {
  return {
    name,
    annotations: {
      "argocd.argoproj.io/sync-wave": wave,
    },
  };
}

const PVC_MATCH_CONSTRAINTS = {
  matchPolicy: "Equivalent",
  namespaceSelector: {},
  objectSelector: {},
  resourceRules: [
    {
      apiGroups: [""],
      apiVersions: ["v1"],
      operations: ["CREATE", "UPDATE"],
      resources: ["persistentvolumeclaims"],
      scope: "Namespaced",
    },
  ],
};

function createMutationPolicy(
  chart: Chart,
  disposition: "included" | "excluded",
): void {
  const enabled = disposition === "included";
  const policyName = `pvc-backup-${disposition}.sjer.red`;
  new ApiObject(chart, `pvc-backup-${disposition}-mutation-policy`, {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "MutatingAdmissionPolicy",
    metadata: admissionPolicyMetadata(
      policyName,
      PVC_BACKUP_ADMISSION_POLICY_SYNC_WAVE,
    ),
    spec: {
      failurePolicy: "Fail",
      reinvocationPolicy: "IfNeeded",
      matchConstraints: PVC_MATCH_CONSTRAINTS,
      matchConditions: [
        {
          name: `is-${disposition}`,
          expression: enabled
            ? INCLUDED_EXPRESSION.replaceAll(
                "variables.policyKey",
                POLICY_KEY_EXPRESSION,
              )
            : EXCLUDED_EXPRESSION.replaceAll(
                "variables.policyKey",
                POLICY_KEY_EXPRESSION,
              ),
        },
      ],
      mutations: [
        {
          patchType: "ApplyConfiguration",
          applyConfiguration: {
            expression: `Object{metadata: Object.metadata{labels: {'velero.io/backup': '${enabled ? "enabled" : "disabled"}', 'velero.io/exclude-from-backup': '${enabled ? "false" : "true"}'}}}`,
          },
        },
      ],
    },
  });

  new ApiObject(chart, `pvc-backup-${disposition}-mutation-binding`, {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "MutatingAdmissionPolicyBinding",
    metadata: admissionPolicyMetadata(
      policyName,
      PVC_BACKUP_ADMISSION_BINDING_SYNC_WAVE,
    ),
    spec: {
      policyName,
    },
  });
}

export function createPvcBackupAdmissionPolicies(chart: Chart): void {
  createMutationPolicy(chart, "included");
  createMutationPolicy(chart, "excluded");

  const policyName = "pvc-backup-policy.sjer.red";
  new ApiObject(chart, "pvc-backup-validation-policy", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: admissionPolicyMetadata(
      policyName,
      PVC_BACKUP_ADMISSION_POLICY_SYNC_WAVE,
    ),
    spec: {
      failurePolicy: "Fail",
      matchConstraints: PVC_MATCH_CONSTRAINTS,
      // A PVC that is already terminating cannot be restored by an update.
      // Skip validation so Kubernetes controllers and operators can remove
      // finalizers even after the retired claim leaves the policy catalog.
      matchConditions: [
        {
          name: "not-terminating",
          expression: "!has(object.metadata.deletionTimestamp)",
        },
      ],
      variables: [
        {
          name: "policyKey",
          expression: POLICY_KEY_EXPRESSION,
        },
        {
          name: "included",
          expression: INCLUDED_EXPRESSION,
        },
        {
          name: "excluded",
          expression: EXCLUDED_EXPRESSION,
        },
        {
          name: "explicitLabels",
          expression: EXPLICIT_LABELS_EXPRESSION,
        },
      ],
      validations: [
        {
          // A restored source still carries explicit labels, including when a
          // broad selector would accidentally include another application's PVC.
          expression: `object.metadata.namespace != '${MEDIA_RESTORE_NAMESPACE}' || variables.excluded`,
          message:
            "Only classified Media recovery copies are permitted in the restore namespace",
          reason: "Forbidden",
        },
        {
          expression:
            "variables.included || variables.excluded || variables.explicitLabels",
          message:
            "PVC is absent from the explicit backup policy; classify it before creation or update",
          reason: "Forbidden",
        },
        {
          expression:
            "!variables.included || (object.metadata.labels['velero.io/backup'] == 'enabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'false')",
          message:
            "Included PVC must have the enabled Velero backup label pair",
          reason: "Invalid",
        },
        {
          expression:
            "!variables.excluded || (object.metadata.labels['velero.io/backup'] == 'disabled' && object.metadata.labels['velero.io/exclude-from-backup'] == 'true')",
          message:
            "Excluded PVC must have the disabled Velero backup label pair",
          reason: "Invalid",
        },
      ],
    },
  });

  new ApiObject(chart, "pvc-backup-validation-binding", {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: admissionPolicyMetadata(
      policyName,
      PVC_BACKUP_ADMISSION_BINDING_SYNC_WAVE,
    ),
    spec: {
      policyName,
      validationActions: ["Deny"],
    },
  });
}
