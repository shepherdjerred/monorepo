import { createHash } from "node:crypto";
import { z } from "zod";
import { normalizeKubernetesVolumeDefaults } from "@shepherdjerred/ops-model/kubernetes-volumes.ts";
import {
  HOMELAB_CA_BUNDLE,
  HOMELAB_CA_BUNDLE_FILE,
} from "@shepherdjerred/ops-model/kubernetes/homelab-ca.ts";

export const IMAGE_REFRESH_NAMESPACE = "delivery-image-refresh-jobs";
export const IMAGE_REFRESH_QUEUE = "delivery";
const IMAGE_REFRESH_CA_DIRECTORY = "/var/run/image-refresh-ca";
export const IMAGE_REFRESH_CA = `${IMAGE_REFRESH_CA_DIRECTORY}/${HOMELAB_CA_BUNDLE_FILE}`;
const PREFIX = "delivery.shepherdjerred.com/";
const REQUEST = z
  .object({
    intentId: z.uuid(),
    runnerImage: z
      .string()
      .regex(/^docker\.io\/shepherdjerred\/ci-base@sha256:[a-f0-9]{64}$/u),
  })
  .strict();

function canonical(value: unknown): string {
  if (Array.isArray(value))
    return `[${value.map((item) => canonical(item)).join(",")}]`;
  if (value !== null && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, item]) => `${JSON.stringify(key)}:${canonical(item)}`)
      .join(",")}}`;
  return JSON.stringify(value);
}

/** One unqueued Job per immutable intent and trusted, separately qualified runner. */
export function imageRefreshJobManifest(raw: unknown) {
  const input = REQUEST.parse(raw);
  const hash = createHash("sha256").update(canonical(input)).digest("hex");
  const limits = { cpu: "8", memory: "16Gi", "ephemeral-storage": "32Gi" };
  const requests = { cpu: "2", memory: "8Gi", "ephemeral-storage": "32Gi" };
  const securityContext = {
    allowPrivilegeEscalation: false,
    readOnlyRootFilesystem: true,
    capabilities: { drop: ["ALL"] },
  };
  return {
    apiVersion: "batch/v1",
    kind: "Job",
    metadata: {
      name: `delivery-refresh-${hash.slice(0, 40)}`,
      namespace: IMAGE_REFRESH_NAMESPACE,
      labels: { app: "delivery-image-refresh" },
      annotations: {
        [`${PREFIX}request`]: input.intentId,
        [`${PREFIX}fingerprint`]: hash,
      },
    },
    spec: {
      suspend: true,
      parallelism: 1,
      completions: 1,
      backoffLimit: 0,
      activeDeadlineSeconds: 21_600,
      template: {
        metadata: { labels: { app: "delivery-image-refresh" } },
        spec: {
          restartPolicy: "Never",
          serviceAccountName: "delivery-image-refresh",
          automountServiceAccountToken: false,
          priorityClassName: "batch-low",
          nodeSelector: { "kubernetes.io/hostname": "liskov" },
          tolerations: [
            {
              key: "ci",
              operator: "Equal",
              value: "only",
              effect: "NoSchedule",
            },
          ],
          imagePullSecrets: [
            { name: "dockerhub-pull-delivery-image-refresh-jobs" },
          ],
          securityContext: {
            runAsUser: 1000,
            runAsGroup: 1000,
            fsGroup: 1000,
            runAsNonRoot: true,
            seccompProfile: { type: "RuntimeDefault" },
          },
          volumes: [
            { name: "workspace", emptyDir: { sizeLimit: "32Gi" } },
            { name: "verified", emptyDir: { sizeLimit: "16Mi" } },
            {
              name: "token",
              projected: {
                sources: [
                  {
                    serviceAccountToken: {
                      audience: "delivery-image-refresh",
                      expirationSeconds: 600,
                      path: "token",
                    },
                  },
                ],
              },
            },
            {
              name: "ca",
              configMap: {
                name: HOMELAB_CA_BUNDLE,
                items: [
                  { key: HOMELAB_CA_BUNDLE_FILE, path: HOMELAB_CA_BUNDLE_FILE },
                ],
              },
            },
          ],
          initContainers: [
            {
              name: "verify",
              image: input.runnerImage,
              command: [
                "/usr/local/bin/image-refresh-bun",
                "/opt/image-refresh/verifier.mjs",
              ],
              securityContext,
              env: [
                { name: "IMAGE_REFRESH_INTENT_ID", value: input.intentId },
                {
                  name: "POD_UID",
                  valueFrom: { fieldRef: { fieldPath: "metadata.uid" } },
                },
                { name: "NODE_EXTRA_CA_CERTS", value: IMAGE_REFRESH_CA },
              ],
              volumeMounts: [
                { name: "verified", mountPath: "/verified" },
                {
                  name: "token",
                  mountPath: "/var/run/image-refresh-token",
                  readOnly: true,
                },
                {
                  name: "ca",
                  mountPath: IMAGE_REFRESH_CA_DIRECTORY,
                  readOnly: true,
                },
              ],
              resources: { requests, limits },
            },
          ],
          containers: [
            {
              name: "stage",
              image: input.runnerImage,
              command: ["/bin/bash", "/opt/image-refresh/run.sh"],
              workingDir: "/workspace",
              securityContext,
              env: [
                {
                  name: "DOCKERHUB_USERNAME",
                  valueFrom: {
                    secretKeyRef: {
                      name: "delivery-image-refresh-registry",
                      key: "DOCKERHUB_USERNAME",
                    },
                  },
                },
                {
                  name: "DOCKERHUB_PUBLISH_TOKEN",
                  valueFrom: {
                    secretKeyRef: {
                      name: "delivery-image-refresh-registry",
                      key: "DOCKERHUB_PUBLISH_TOKEN",
                    },
                  },
                },
              ],
              volumeMounts: [
                { name: "workspace", mountPath: "/workspace" },
                { name: "verified", mountPath: "/verified", readOnly: true },
              ],
              resources: { requests, limits },
            },
          ],
        },
      },
    },
  };
}

export type ImageRefreshJobManifest = ReturnType<
  typeof imageRefreshJobManifest
>;

function record(value: unknown): Record<string, unknown> {
  return z.record(z.string(), z.unknown()).parse(value);
}

function stripDefaults(
  input: Record<string, unknown>,
  defaults: Record<string, unknown>,
) {
  return Object.fromEntries(
    Object.entries(input).filter(([key, value]) => defaults[key] !== value),
  );
}

function normalizePod(raw: unknown) {
  const pod = stripDefaults(record(structuredClone(raw)), {
    dnsPolicy: "ClusterFirst",
    schedulerName: "default-scheduler",
    terminationGracePeriodSeconds: 30,
    enableServiceLinks: true,
  });
  if (pod["serviceAccount"] === pod["serviceAccountName"])
    delete pod["serviceAccount"];
  for (const field of ["containers", "initContainers"]) {
    pod[field] = z
      .array(z.record(z.string(), z.unknown()))
      .parse(pod[field])
      .map((container) =>
        stripDefaults(container, {
          imagePullPolicy: "IfNotPresent",
          terminationMessagePath: "/dev/termination-log",
          terminationMessagePolicy: "File",
        }),
      );
  }
  pod["volumes"] = normalizeKubernetesVolumeDefaults(pod["volumes"]);
  const refs = (value: unknown): unknown => {
    if (Array.isArray(value)) return value.map((item) => refs(item));
    if (value === null || typeof value !== "object") return value;
    return Object.fromEntries(
      Object.entries(value).map(([key, item]) => [
        key,
        key === "fieldRef"
          ? stripDefaults(record(item), { apiVersion: "v1" })
          : refs(item),
      ]),
    );
  };
  return refs(pod);
}

type RefreshManifest = ReturnType<typeof imageRefreshJobManifest>;

function assertJobIdentity(
  metadata: Record<string, unknown>,
  expected: RefreshManifest,
  expectedUid: string,
) {
  const annotations = record(metadata["annotations"]);
  const labels = record(metadata["labels"]);
  if (
    expectedUid.length === 0 ||
    metadata["namespace"] !== IMAGE_REFRESH_NAMESPACE ||
    metadata["name"] !== expected.metadata.name ||
    metadata["uid"] !== expectedUid ||
    annotations[`${PREFIX}request`] !==
      expected.metadata.annotations[`${PREFIX}request`] ||
    annotations[`${PREFIX}fingerprint`] !==
      expected.metadata.annotations[`${PREFIX}fingerprint`] ||
    labels["app"] !== "delivery-image-refresh" ||
    Object.keys(labels).some(
      (key) => !["app", "kueue.x-k8s.io/queue-name"].includes(key),
    ) ||
    (labels["kueue.x-k8s.io/queue-name"] !== undefined &&
      labels["kueue.x-k8s.io/queue-name"] !== IMAGE_REFRESH_QUEUE)
  )
    throw new Error(
      "Image refresh Job identity differs from its frozen request",
    );
  return labels;
}

function assertJobPolicy(
  job: Record<string, unknown>,
  labels: Record<string, unknown>,
) {
  const spec = record(job["spec"]);
  if (
    (spec["suspend"] !== true && spec["suspend"] !== false) ||
    (labels["kueue.x-k8s.io/queue-name"] === undefined && !spec["suspend"])
  )
    throw new Error("Unqueued image refresh Job must remain suspended");
  const allowedJobFields = new Set([
    "suspend",
    "parallelism",
    "completions",
    "backoffLimit",
    "activeDeadlineSeconds",
    "completionMode",
    "manualSelector",
    "managedBy",
    "selector",
    "template",
  ]);
  if (Object.keys(spec).some((key) => !allowedJobFields.has(key)))
    throw new Error("Image refresh Job has unexpected execution policy fields");
  if (
    spec["parallelism"] !== 1 ||
    spec["completions"] !== 1 ||
    spec["backoffLimit"] !== 0 ||
    spec["activeDeadlineSeconds"] !== 21_600 ||
    (spec["completionMode"] !== undefined &&
      spec["completionMode"] !== "NonIndexed") ||
    (spec["manualSelector"] !== undefined &&
      spec["manualSelector"] !== false) ||
    (spec["managedBy"] !== undefined &&
      spec["managedBy"] !== "kubernetes.io/job-controller") ||
    spec["podFailurePolicy"] !== undefined ||
    spec["successPolicy"] !== undefined ||
    spec["ttlSecondsAfterFinished"] !== undefined
  )
    throw new Error(
      "Image refresh Job execution policy differs from its frozen request",
    );
  return spec;
}

function assertJobSelector(spec: Record<string, unknown>, expectedUid: string) {
  if (
    spec["selector"] !== undefined &&
    canonical(spec["selector"]) !==
      canonical({
        matchLabels: { "batch.kubernetes.io/controller-uid": expectedUid },
      })
  )
    throw new Error("Image refresh Job selector differs from its UID");
}

function assertJobTemplate(
  spec: Record<string, unknown>,
  expected: RefreshManifest,
  expectedUid: string,
) {
  const template = record(spec["template"]);
  const templateMetadata = record(template["metadata"]);
  const podLabels = record(templateMetadata["labels"]);
  if (
    templateMetadata["annotations"] !== undefined ||
    Object.keys(templateMetadata).some((key) => key !== "labels") ||
    Object.keys(podLabels).some(
      (key) =>
        ![
          "app",
          "batch.kubernetes.io/controller-uid",
          "controller-uid",
          "batch.kubernetes.io/job-name",
          "job-name",
        ].includes(key),
    )
  )
    throw new Error("Image refresh Job has unexpected pod metadata");
  if (
    podLabels["app"] !== "delivery-image-refresh" ||
    (podLabels["batch.kubernetes.io/controller-uid"] !== undefined &&
      podLabels["batch.kubernetes.io/controller-uid"] !== expectedUid) ||
    (podLabels["controller-uid"] !== undefined &&
      podLabels["controller-uid"] !== expectedUid) ||
    (podLabels["batch.kubernetes.io/job-name"] !== undefined &&
      podLabels["batch.kubernetes.io/job-name"] !== expected.metadata.name) ||
    (podLabels["job-name"] !== undefined &&
      podLabels["job-name"] !== expected.metadata.name)
  )
    throw new Error(
      "Image refresh Job pod identity differs from its frozen request",
    );
  if (
    canonical(normalizePod(template["spec"])) !==
    canonical(normalizePod(expected.spec.template.spec))
  )
    throw new Error(
      "Image refresh Job pod specification differs from its frozen request",
    );
}

/** Compare the full execution shape, not the attacker-writable annotation. */
export function assertImageRefreshJob(
  raw: unknown,
  request: unknown,
  expectedUid: string,
) {
  const expected = imageRefreshJobManifest(request);
  const job = record(raw);
  const labels = assertJobIdentity(
    record(job["metadata"]),
    expected,
    expectedUid,
  );
  const spec = assertJobPolicy(job, labels);
  assertJobSelector(spec, expectedUid);
  assertJobTemplate(spec, expected, expectedUid);
}
