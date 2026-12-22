import { ApiObject, type Chart } from "cdk8s";
import {
  APPLICATION_SYNC_WAVES,
  ARGOCD_SYNC_WAVE_ANNOTATION,
} from "@shepherdjerred/homelab/cdk8s/src/application-release-policy.ts";
import {
  RENOVATE_VERIFICATION_CONTAINERS as CONTAINERS,
  RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT,
  RENOVATE_VERIFICATION_IMAGE_PATTERN,
  RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS,
  RENOVATE_VERIFICATION_JOB_NAME_PATTERN,
  RENOVATE_VERIFICATION_JOB_TTL_SECONDS,
  RENOVATE_VERIFICATION_MAX_REQUEST_BYTES,
  RENOVATE_VERIFICATION_MOUNTS,
  RENOVATE_VERIFICATION_NAMESPACE,
  RENOVATE_VERIFICATION_PULL_SECRET,
  RENOVATE_VERIFICATION_REQUEST_FILE,
  RENOVATE_VERIFICATION_RESOURCES,
  RENOVATE_VERIFICATION_RUNNER,
  RENOVATE_VERIFICATION_SEAL_COMMAND,
  RENOVATE_VERIFICATION_SERVICE_ACCOUNT,
  RENOVATE_VERIFICATION_VOLUME_SIZES,
  RENOVATE_VERIFICATION_WORKING_DIR,
  RENOVATE_VERIFICATION_WORKLOAD_LABEL,
} from "homelab/src/renovate-verification-policy.ts";

const CONTROLLER = `system:serviceaccount:temporal:${RENOVATE_VERIFICATION_CONTROLLER_ACCOUNT}`;
const JOB_LABEL = "batch.kubernetes.io/job-name";
const cel = JSON.stringify;

function requiredLabel(object: string) {
  const labels = `${object}.metadata.labels`;
  const key = cel(RENOVATE_VERIFICATION_WORKLOAD_LABEL);
  return `has(${labels}) && ${key} in ${labels} && ${labels}[${key}] == 'true'`;
}

function absentOrEmpty(field: string) {
  return `(!has(${field}) || size(${field}) == 0)`;
}

function absentOrFalse(field: string) {
  return `(!has(${field}) || !${field})`;
}

function absentFields(object: string, fields: readonly string[]) {
  return fields.map((field) => `!has(${object}.${field})`).join(" && ");
}

function optionalFieldUnchanged(field: string) {
  return `((!has(object.${field}) && !has(oldObject.${field})) || (has(object.${field}) && has(oldObject.${field}) && object.${field} == oldObject.${field}))`;
}

/**
 * Skips policy re-evaluation only for metadata/finalizer cleanup UPDATEs on
 * already-terminating objects (e.g. Kubernetes GC stripping `foregroundDeletion`
 * after policy constants like `ttlSecondsAfterFinished` change).
 * Any CREATE, non-terminating UPDATE, subresource UPDATE, immutable content
 * mutation, or attempt to add a new finalizer still evaluates all validations.
 */
function notTerminatingGcCleanup(immutableContentUnchanged: string) {
  const noFinalizersAdded =
    "(!has(object.metadata.finalizers) || object.metadata.finalizers.all(f, has(oldObject.metadata.finalizers) && f in oldObject.metadata.finalizers))";
  return [
    {
      name: "not-terminating-gc-cleanup",
      expression: `!(request.operation == 'UPDATE' && (!has(request.subResource) || request.subResource == '') && has(object.metadata.deletionTimestamp) && has(oldObject.metadata.deletionTimestamp) && ${immutableContentUnchanged} && ${noFinalizersAdded})`,
    },
  ];
}

function validation(expression: string, message: string) {
  return { expression, message, reason: "Forbidden" };
}

function ownerIsJob(owner: string, name: string) {
  return `${owner}.apiVersion == 'batch/v1' && ${owner}.kind == 'Job' && ${owner}.name == ${name} && has(${owner}.controller) && ${owner}.controller && size(${owner}.uid) > 0`;
}

function resourceLimits(role: keyof typeof RENOVATE_VERIFICATION_RESOURCES) {
  const resources = RENOVATE_VERIFICATION_RESOURCES[role];
  return (["requests", "limits"] as const)
    .flatMap((field) => {
      const map = `variables.${role}.resources.${field}`;
      return [
        `size(${map}) == 2`,
        ...(["cpu", "memory"] as const).map((key) => {
          const entry = cel(key);
          return `${entry} in ${map} && quantity(string(${map}[${entry}])) == quantity(${cel(resources[field][key])})`;
        }),
      ];
    })
    .join(" && ");
}

function mountLayout(role: keyof typeof RENOVATE_VERIFICATION_MOUNTS) {
  const mounts = RENOVATE_VERIFICATION_MOUNTS[role];
  const field = `variables.${role}.volumeMounts`;
  const matches = mounts.map((mount) => {
    const readOnly =
      "readOnly" in mount
        ? "has(m.readOnly) && m.readOnly"
        : absentOrFalse("m.readOnly");
    return `(m.name == ${cel(mount.name)} && m.mountPath == ${cel(mount.mountPath)} && ${readOnly})`;
  });
  return `size(${field}) == ${String(mounts.length)} && ${field}.all(m, ${absentFields(
    "m",
    ["subPath", "subPathExpr", "mountPropagation", "recursiveReadOnly"],
  )} && (${matches.join(" || ")}))`;
}

function fixedContainer(role: keyof typeof CONTAINERS) {
  const container = `variables.${role}`;
  const security = `${container}.securityContext`;
  const seal = role === "seal";
  const command = seal
    ? RENOVATE_VERIFICATION_SEAL_COMMAND
    : [
        "bun",
        RENOVATE_VERIFICATION_RUNNER,
        role === "fetch" ? "acquire" : "verify",
      ];
  const uid = seal ? "0" : "1000";
  const identity = seal
    ? absentOrFalse(`${security}.runAsNonRoot`)
    : `${security}.runAsNonRoot`;
  const capabilities = `${security}.capabilities.add`;
  return [
    `${container}.name == ${cel(CONTAINERS[role])}`,
    `${container}.image == variables.fetch.image`,
    `${container}.imagePullPolicy == 'IfNotPresent'`,
    `${container}.command == ${cel(command)}`,
    `(!has(${container}.terminationMessagePath) || ${container}.terminationMessagePath == '/dev/termination-log') && (!has(${container}.terminationMessagePolicy) || ${container}.terminationMessagePolicy == 'File')`,
    seal
      ? `!has(${container}.workingDir)`
      : `${container}.workingDir == ${cel(RENOVATE_VERIFICATION_WORKING_DIR)}`,
    ...["args", "env", "envFrom", "ports", "volumeDevices"].map((field) =>
      absentOrEmpty(`${container}.${field}`),
    ),
    ...["stdin", "stdinOnce", "tty"].map((field) =>
      absentOrFalse(`${container}.${field}`),
    ),
    absentFields(container, [
      "lifecycle",
      "livenessProbe",
      "readinessProbe",
      "startupProbe",
      "restartPolicy",
      "resizePolicy",
    ]),
    `${security}.runAsUser == ${uid} && ${security}.runAsGroup == ${uid} && ${identity}`,
    `${security}.readOnlyRootFilesystem && !${security}.allowPrivilegeEscalation && ${absentOrFalse(`${security}.privileged`)}`,
    `${security}.capabilities.drop == ['ALL']`,
    seal ? `${capabilities} == ['NET_ADMIN']` : absentOrEmpty(capabilities),
    absentFields(security, [
      "seccompProfile",
      "seLinuxOptions",
      "windowsOptions",
      "appArmorProfile",
    ]),
    `(!has(${security}.procMount) || ${security}.procMount == 'Default')`,
    resourceLimits(role),
    absentOrEmpty(`${container}.resources.claims`),
    seal ? absentOrEmpty(`${container}.volumeMounts`) : mountLayout(role),
  ].join(" && ");
}

function fixedVolumes() {
  const emptyDirs = Object.entries(RENOVATE_VERIFICATION_VOLUME_SIZES).map(
    ([name, size]) =>
      `(v.name == ${cel(name)} && has(v.emptyDir) && (!has(v.emptyDir.medium) || v.emptyDir.medium == '') && quantity(string(v.emptyDir.sizeLimit)) == quantity(${cel(size)}))`,
  );
  const items = "v.configMap.items";
  const file = cel(RENOVATE_VERIFICATION_REQUEST_FILE);
  const configMap = `(v.name == 'request' && has(v.configMap) && v.configMap.name == variables.jobName && ${absentOrFalse("v.configMap.optional")} && (!has(v.configMap.defaultMode) || v.configMap.defaultMode == 420) && (${absentOrEmpty(items)} || (size(${items}) == 1 && ${items}.all(i, i.key == ${file} && i.path == ${file} && (!has(i.mode) || i.mode == 420)))))`;
  return `size(variables.pod.volumes) == ${String(emptyDirs.length + 1)} && variables.pod.volumes.all(v, ${[configMap, ...emptyDirs].join(" || ")})`;
}

function fixedPod() {
  const pod = "variables.pod";
  const security = `${pod}.securityContext`;
  return [
    `${pod}.serviceAccountName == ${cel(RENOVATE_VERIFICATION_SERVICE_ACCOUNT)}`,
    `(!has(${pod}.serviceAccount) || ${pod}.serviceAccount == ${pod}.serviceAccountName)`,
    `!${pod}.automountServiceAccountToken && !${pod}.enableServiceLinks`,
    `${pod}.restartPolicy == 'Never' && (!has(${pod}.dnsPolicy) || ${pod}.dnsPolicy == 'ClusterFirst')`,
    `size(${pod}.imagePullSecrets) == 1 && ${pod}.imagePullSecrets.all(s, s.name == ${cel(RENOVATE_VERIFICATION_PULL_SECRET)})`,
    ...["hostNetwork", "hostPID", "hostIPC", "shareProcessNamespace"].map(
      (field) => absentOrFalse(`${pod}.${field}`),
    ),
    `(!has(${pod}.hostUsers) || ${pod}.hostUsers)`,
    absentFields(pod, [
      "dnsConfig",
      "runtimeClassName",
      "hostname",
      "subdomain",
    ]),
    ...["ephemeralContainers", "hostAliases", "resourceClaims"].map((field) =>
      absentOrEmpty(`${pod}.${field}`),
    ),
    `${security}.fsGroup == 1000 && ${security}.seccompProfile.type == 'RuntimeDefault'`,
    absentFields(security, [
      "seLinuxOptions",
      "windowsOptions",
      "appArmorProfile",
    ]),
    ...["sysctls", "supplementalGroups"].map((field) =>
      absentOrEmpty(`${security}.${field}`),
    ),
    `size(${pod}.containers) == 1 && size(${pod}.initContainers) == 2`,
    `variables.fetch.image.matches(${cel(RENOVATE_VERIFICATION_IMAGE_PATTERN)})`,
  ].join(" && ");
}

function policy(
  chart: Chart,
  name: string,
  configuration: {
    resourceRules: readonly object[];
    matchConditions: readonly { name: string; expression: string }[];
    variables: readonly object[];
    validations: readonly object[];
  },
) {
  const { resourceRules, matchConditions, variables, validations } =
    configuration;
  new ApiObject(chart, name, {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicy",
    metadata: {
      name,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionPolicy,
      },
    },
    spec: {
      failurePolicy: "Fail",
      matchConstraints: {
        namespaceSelector: {
          matchLabels: {
            "kubernetes.io/metadata.name": RENOVATE_VERIFICATION_NAMESPACE,
          },
        },
        resourceRules,
      },
      matchConditions,
      variables,
      validations,
    },
  });
  new ApiObject(chart, `${name}-binding`, {
    apiVersion: "admissionregistration.k8s.io/v1",
    kind: "ValidatingAdmissionPolicyBinding",
    metadata: {
      name: `${name}-binding`,
      annotations: {
        [ARGOCD_SYNC_WAVE_ANNOTATION]: APPLICATION_SYNC_WAVES.admissionBinding,
      },
    },
    spec: { policyName: name, validationActions: ["Deny"] },
  });
}

function workloadValidations() {
  return [
    validation(
      fixedPod(),
      "Renovate verification requires the fixed isolated Pod configuration",
    ),
    validation(
      fixedVolumes(),
      "Renovate verification requires the exact request and bounded scratch volumes",
    ),
    ...(["fetch", "seal", "verify"] as const).map((role) =>
      validation(
        fixedContainer(role),
        `Renovate verification requires the exact ${role} container`,
      ),
    ),
  ];
}

/** The namespace admits NET_ADMIN solely for the immutable network seal init. */
export function createRenovateVerificationAdmission(chart: Chart): void {
  const containerVariables = [
    { name: "fetch", expression: "variables.pod.initContainers[0]" },
    { name: "seal", expression: "variables.pod.initContainers[1]" },
    { name: "verify", expression: "variables.pod.containers[0]" },
  ];
  const jobName = `variables.jobName.matches(${cel(RENOVATE_VERIFICATION_JOB_NAME_PATTERN)})`;
  const controller = `request.userInfo.username == ${cel(CONTROLLER)}`;
  policy(chart, "renovate-verification-jobs.sjer.red", {
    resourceRules: [
      {
        apiGroups: ["batch"],
        apiVersions: ["v1"],
        resources: ["jobs"],
        operations: ["CREATE", "UPDATE"],
      },
    ],
    matchConditions: notTerminatingGcCleanup("object.spec == oldObject.spec"),
    variables: [
      { name: "pod", expression: "object.spec.template.spec" },
      { name: "jobName", expression: "object.metadata.name" },
      ...containerVariables,
    ],
    validations: [
      validation(
        `request.operation != 'CREATE' || ${controller}`,
        "Only the trusted Temporal controller can create Renovate verification jobs",
      ),
      validation(
        `${jobName} && ${requiredLabel("object")} && ${requiredLabel("object.spec.template")}`,
        "Renovate verification job identity must match its workload",
      ),
      validation(
        `object.spec.parallelism == 1 && object.spec.completions == 1 && object.spec.backoffLimit == 0 && object.spec.activeDeadlineSeconds == ${String(RENOVATE_VERIFICATION_JOB_DEADLINE_SECONDS)} && object.spec.ttlSecondsAfterFinished == ${String(RENOVATE_VERIFICATION_JOB_TTL_SECONDS)} && ${absentOrFalse("object.spec.suspend")} && ${absentOrFalse("object.spec.manualSelector")} && (!has(object.spec.completionMode) || object.spec.completionMode == 'NonIndexed') && (!has(object.spec.managedBy) || object.spec.managedBy == 'kubernetes.io/job-controller') && ${absentFields("object.spec", ["successPolicy", "podFailurePolicy", "backoffLimitPerIndex", "maxFailedIndexes"])}`,
        "Renovate verification jobs must be bounded single attempts",
      ),
      validation(
        "!has(variables.pod.nodeName)",
        "The scheduler places Renovate verification jobs",
      ),
      ...workloadValidations(),
    ],
  });
  policy(chart, "renovate-verification-pods.sjer.red", {
    resourceRules: [
      {
        apiGroups: [""],
        apiVersions: ["v1"],
        resources: ["pods"],
        operations: ["CREATE", "UPDATE"],
      },
      {
        apiGroups: [""],
        apiVersions: ["v1"],
        resources: ["pods/ephemeralcontainers"],
        operations: ["UPDATE"],
      },
    ],
    matchConditions: notTerminatingGcCleanup("object.spec == oldObject.spec"),
    variables: [
      { name: "pod", expression: "object.spec" },
      {
        name: "jobName",
        expression: `object.metadata.labels[${cel(JOB_LABEL)}]`,
      },
      ...containerVariables,
    ],
    validations: [
      validation(
        `${jobName} && ${requiredLabel("object")} && size(object.metadata.ownerReferences) == 1 && object.metadata.ownerReferences.all(o, ${ownerIsJob("o", "variables.jobName")})`,
        "Renovate verification pods must be owned by their Job",
      ),
      ...workloadValidations(),
    ],
  });
  policy(chart, "renovate-verification-requests.sjer.red", {
    resourceRules: [
      {
        apiGroups: [""],
        apiVersions: ["v1"],
        resources: ["configmaps"],
        operations: ["CREATE", "UPDATE"],
      },
    ],
    matchConditions: notTerminatingGcCleanup(
      ["data", "binaryData", "immutable"]
        .map((field) => optionalFieldUnchanged(field))
        .join(" && "),
    ),
    variables: [],
    validations: [
      validation(
        `request.operation != 'CREATE' || ${controller}`,
        "Only the trusted Temporal controller can submit verification requests",
      ),
      validation(
        `object.metadata.name.matches(${cel(RENOVATE_VERIFICATION_JOB_NAME_PATTERN)}) && ${requiredLabel("object")} && size(object.metadata.ownerReferences) == 1 && object.metadata.ownerReferences.all(o, ${ownerIsJob("o", "object.metadata.name")} && ${absentOrFalse("o.blockOwnerDeletion")})`,
        "Requests must be owned by the exact verification Job",
      ),
      validation(
        `object.immutable && size(object.data) == 1 && ${cel(RENOVATE_VERIFICATION_REQUEST_FILE)} in object.data && size(bytes(object.data[${cel(RENOVATE_VERIFICATION_REQUEST_FILE)}])) <= ${String(RENOVATE_VERIFICATION_MAX_REQUEST_BYTES)} && ${absentOrEmpty("object.binaryData")}`,
        "Verification requests must contain one bounded immutable JSON input",
      ),
    ],
  });
}
