import { z } from "zod";
import {
  DELIVERY_FIRST_RELEASE_NAMESPACE_READER,
  DELIVERY_KUBERNETES_READERS,
} from "@shepherdjerred/ops-model/delivery-readers.ts";
import { DeliveryError } from "#domain/error.ts";
import { fingerprint } from "#infrastructure/delivery-records.ts";
import {
  projectedReader,
  type KubernetesRead,
} from "#infrastructure/kubernetes/projected-reader.ts";
import type { RenderedApplication } from "#shared/model/application-render.ts";

/** AI-1182's frozen chart renders exactly these objects and has no hooks. */
export const ARTIFACTS_FIRST_RELEASE = {
  environment: "artifacts/prod",
  application: "artifacts",
  recipe: "artifacts/prod/2",
  namespace: "artifacts",
  component: "chart:artifacts",
  version: "2.0.0-1020626",
  uri: "https://charts.tailnet-1a49.ts.net/charts/artifacts-2.0.0-1020626.tgz",
  digest:
    "sha256:2a6f233826b975cb9dd0292cb5c9ce85d2870c7863dd3bd59886efc6a3adc909",
  bodyDigest:
    "a8bad9893b091db0a6d35c849ce4c70f6f276025dfba5c841d7c603f5e9e93aa",
} as const;

const RESOURCES = new Set([
  "/Namespace//artifacts",
  "/Service/artifacts/artifacts",
  "acid.zalan.do/postgresql/artifacts/artifacts-postgresql",
  "apps/Deployment/artifacts/artifacts",
  "monitoring.coreos.com/ServiceMonitor/artifacts/artifacts-service-monitor",
  "networking.k8s.io/Ingress/artifacts/artifacts-artifacts-content-ingress-ingress",
  "networking.k8s.io/Ingress/artifacts/artifacts-artifacts-ingress-ingress",
  "networking.k8s.io/NetworkPolicy/artifacts/artifacts-app-netpol",
  "networking.k8s.io/NetworkPolicy/artifacts/artifacts-pg-netpol",
  "onepassword.com/OnePasswordItem/artifacts/artifacts-artifacts-seaweedfs-1p",
  "onepassword.com/OnePasswordItem/artifacts/dockerhub-pull-artifacts",
]);

const StringMap = z.record(z.string(), z.string());
const JsonObject = z.record(z.string(), z.json());
const Timestamp = z.iso.datetime({ offset: true });
const NoOperationSchema = z.object({
  operation: z.null().optional(),
  status: z.object({
    operationState: z.never().optional(),
    history: z.tuple([]).optional(),
  }),
});
const FirstApplicationSchema = NoOperationSchema.strict().extend({
  apiVersion: z.literal("argoproj.io/v1alpha1"),
  kind: z.literal("Application"),
  metadata: z.strictObject({
    name: z.literal(ARTIFACTS_FIRST_RELEASE.application),
    namespace: z.literal("argocd"),
    uid: z.uuid(),
    creationTimestamp: Timestamp,
    // Argo's controller writes status to the Application object itself.
    // A noninitial Kubernetes generation does not prove a spec edit.
    generation: z.number().int().positive(),
    resourceVersion: z.string().min(1),
    labels: StringMap,
    annotations: StringMap,
    finalizers: z.tuple([]).optional(),
    managedFields: z.array(JsonObject).optional(),
  }),
  spec: JsonObject,
  status: NoOperationSchema.shape.status.extend({
    conditions: z.tuple([]).optional(),
    sourceHydrator: z.strictObject({}).optional(),
    health: z.object({ status: z.literal("Missing") }),
    reconciledAt: Timestamp,
    sync: z.object({
      status: z.literal("OutOfSync"),
      revision: z.literal(ARTIFACTS_FIRST_RELEASE.version),
      comparedTo: z.strictObject({
        source: JsonObject,
        destination: JsonObject,
      }),
    }),
    resources: z
      .array(
        z.object({
          group: z.string().default(""),
          kind: z.string().min(1),
          namespace: z.string().default(""),
          name: z.string().min(1),
          status: z.literal("OutOfSync"),
          hook: z.literal(false).optional(),
          orphaned: z.literal(false).optional(),
          requiresPruning: z.literal(false).optional(),
          requiresDeletionConfirmation: z.literal(false).optional(),
        }),
      )
      .length(RESOURCES.size),
  }),
});

export function hasNoArgoOperation(raw: unknown) {
  return NoOperationSchema.safeParse(raw).success;
}

export type FirstReleaseNamespaceReader = (namespace: string) => Promise<void>;

export function createFirstReleaseNamespaceReader(
  read?: KubernetesRead,
): FirstReleaseNamespaceReader {
  const { name, resourceNames } = DELIVERY_FIRST_RELEASE_NAMESPACE_READER;
  const namespaces: readonly string[] = resourceNames;
  const readNamespace = projectedReader(
    { name, directory: DELIVERY_KUBERNETES_READERS.application.directory },
    read,
  );
  return async (namespace) => {
    if (!namespaces.includes(namespace))
      throw new DeliveryError(
        "PAUSED",
        "Independent first-release readback is unavailable for this namespace; keep target ownership",
      );
    if (
      (await readNamespace(
        `/api/v1/namespaces/${encodeURIComponent(namespace)}`,
      )) !== null
    )
      throw new DeliveryError(
        "CONFLICT",
        `Destination namespace ${namespace} exists; keep target ownership`,
      );
  };
}

type CreationWindow = {
  startedAt: string;
  finishedAt: string;
  deploymentFinishedAt: string;
};
type Application = z.infer<typeof FirstApplicationSchema>;

function matchCreationTime(current: Application, window: CreationWindow) {
  const created = Date.parse(current.metadata.creationTimestamp);
  // Kubernetes serializes creationTimestamp to seconds. Compare its earliest
  // representable instant with the same precision as the stage start.
  const started = Math.floor(Date.parse(window.startedAt) / 1000) * 1000;
  return created >= started && created <= Date.parse(window.finishedAt);
}

function normalizedAnnotations(current: Application, window: CreationWindow) {
  const {
    "argocd.argoproj.io/hydrate": hydrate,
    "argocd.argoproj.io/hydrate-timestamp": timestamp,
    ...authored
  } = current.metadata.annotations;
  if (hydrate === undefined && timestamp === undefined) return authored;
  const parsed = Timestamp.safeParse(timestamp);
  // A hard refresh sets both annotations. The exact Helm source has no
  // hydrator, and this pair must belong to the failed deployment's window.
  if (hydrate !== "hard" || !parsed.success) return null;
  const refreshed = Date.parse(parsed.data);
  return refreshed >= Date.parse(window.startedAt) &&
    refreshed <= Date.parse(window.deploymentFinishedAt)
    ? authored
    : null;
}

function matchesBody(
  current: Application,
  body: RenderedApplication,
  window: CreationWindow,
) {
  const { metadata, spec } = current;
  const annotations = normalizedAnnotations(current, window);
  if (annotations === null) return false;
  // Empty metadata.finalizers and spec.ignoreDifferences are omitted by
  // native serialization. Preserve every other authored field verbatim.
  const projected = {
    apiVersion: current.apiVersion,
    kind: current.kind,
    metadata: {
      name: metadata.name,
      namespace: metadata.namespace,
      labels: metadata.labels,
      annotations,
      finalizers: metadata.finalizers ?? [],
    },
    spec: { ignoreDifferences: [], ...spec },
  };
  return fingerprint(projected) === fingerprint(body);
}

function matchesComparison(
  current: Application,
  body: RenderedApplication,
  window: CreationWindow,
) {
  const status = current.status;
  const comparedAt = Date.parse(status.reconciledAt);
  // The Application controller here normally reconciles every 60 seconds.
  // Refuse stale or future reports even if their recorded revision matches.
  if (
    comparedAt < Date.parse(window.deploymentFinishedAt) ||
    comparedAt > Date.now() ||
    Date.now() - comparedAt > 5 * 60_000
  )
    return false;
  const identities = new Set(
    status.resources.map(({ group, kind, namespace, name }) =>
      [group, kind, namespace, name].join("/"),
    ),
  );
  return (
    identities.size === RESOURCES.size &&
    [...identities].every((identity) => RESOURCES.has(identity)) &&
    fingerprint(status.sync.comparedTo) ===
      fingerprint({
        source: body.spec.source,
        destination: body.spec.destination,
      })
  );
}

export function proveInitialApplication(
  raw: unknown,
  body: RenderedApplication,
  window: CreationWindow,
) {
  const parsed = FirstApplicationSchema.safeParse(raw);
  if (!parsed.success || !matchCreationTime(parsed.data, window))
    throw new DeliveryError(
      "CONFLICT",
      `Application ${body.metadata.name} lacks an untouched incarnation from its apply-safety window; keep target ownership`,
    );
  if (!matchesBody(parsed.data, body, window))
    throw new DeliveryError(
      "CONFLICT",
      `Application ${body.metadata.name} differs from the full creation receipt body; keep target ownership`,
    );
  if (!matchesComparison(parsed.data, body, window))
    throw new DeliveryError(
      "CONFLICT",
      `Application ${body.metadata.name} lacks a fresh exact comparison of its verified first-release chart inventory; keep target ownership`,
    );
  return parsed.data.metadata;
}
