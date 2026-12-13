import { z } from "zod";
import type { CanonicalMountEvidence } from "#shared/canonical-storage.ts";
import {
  MEDIA_APPLICATION_PATH,
  observerDigest,
  ResourceSchema,
  type ObserverRequest,
} from "./wire.ts";
import { readInventory } from "./inventory.ts";
import { canonicalWorkerPod } from "./worker-pod.ts";

const image = z
  .string()
  .regex(/^docker\.io\/shepherdjerred\/temporal-worker@sha256:[a-f0-9]{64}$/u);
const digest = z.string().regex(/^[a-f0-9]{64}$/u);
export const FilesRolloutTarget = z.strictObject({
  applicationUid: z.string().min(1),
  requestId: z.uuid(),
  operationId: z.uuid(),
  revision: z.string().min(1),
  sourceDigest: digest,
  startedAt: z.iso.datetime(),
  expiresAt: z.iso.datetime(),
  deploymentUid: z.string().min(1),
  generation: z.int().positive(),
  specDigest: digest,
  image,
});
const workerName = "media-media-files";
const parameter = z.object({ name: z.string(), value: z.string() });
const source = z.looseObject({
  chart: z.literal("media"),
  repoURL: z.literal("https://charts.tailnet-1a49.ts.net"),
  targetRevision: z.string().min(1),
  helm: z.looseObject({ parameters: z.array(parameter.loose()) }),
});
const application = z.object({
  kind: z.literal("Application"),
  metadata: z.object({
    namespace: z.literal("argocd"),
    name: z.literal("media"),
    uid: z.string().min(1),
    deletionTimestamp: z.never().optional(),
    annotations: z.object({
      "delivery.shepherdjerred.com/environment": z.literal("streambot/prod"),
    }),
  }),
  spec: z.object({
    project: z.literal("workloads"),
    destination: z.object({ namespace: z.literal("media") }),
    source,
  }),
  operation: z.unknown().optional(),
  status: z.object({
    operationState: z.object({
      phase: z.enum(["Running", "Succeeded"]),
      startedAt: z.iso.datetime(),
      finishedAt: z.iso.datetime().optional(),
      operation: z.object({
        info: z.array(parameter),
        sync: z.object({ revision: z.string() }),
      }),
      syncResult: z
        .object({
          source,
          revision: z.string(),
          resources: z.array(
            z.object({
              group: z.string().optional(),
              name: z.string(),
              kind: z.string(),
              namespace: z.string().optional(),
              status: z.string().optional(),
              images: z.array(z.string()).optional(),
            }),
          ),
        })
        .optional(),
    }),
    sync: z.object({ status: z.string(), revision: z.string() }),
    health: z.object({ status: z.string() }),
  }),
});

function singleValue(values: z.infer<typeof parameter>[], name: string) {
  return z
    .tuple([parameter])
    .parse(values.filter((row) => row.name === name))[0].value;
}

function selection(app: z.infer<typeof application>, raw: unknown) {
  const deployment = ResourceSchema.parse(raw);
  const spec = z
    .object({
      replicas: z.literal(1),
      strategy: z.object({ type: z.literal("Recreate") }),
      progressDeadlineSeconds: z.int().positive(),
      template: z.object({
        spec: z.object({
          containers: z.tuple([
            z.object({ name: z.literal("media-files"), image }),
          ]),
        }),
      }),
    })
    .parse(deployment.spec);
  const state = app.status.operationState;
  const desired = app.spec.source;
  const selected = singleValue(
    desired.helm.parameters,
    "delivery.dependencies.temporal-worker",
  );
  if (
    deployment.kind !== "Deployment" ||
    deployment.metadata.name !== workerName ||
    deployment.metadata.deletionTimestamp !== undefined ||
    desired.targetRevision !==
      singleValue(state.operation.info, "ci.sjer.red/revision") ||
    desired.targetRevision !== state.operation.sync.revision ||
    selected !== spec.template.spec.containers[0].image
  )
    return null;
  return FilesRolloutTarget.parse({
    applicationUid: app.metadata.uid,
    requestId: singleValue(state.operation.info, "ci.sjer.red/request-id"),
    operationId: singleValue(state.operation.info, "ci.sjer.red/operation-id"),
    revision: desired.targetRevision,
    sourceDigest: observerDigest(desired),
    startedAt: state.startedAt,
    expiresAt: new Date(
      Date.parse(state.startedAt) + spec.progressDeadlineSeconds * 1000,
    ).toISOString(),
    deploymentUid: deployment.metadata.uid,
    generation: deployment.metadata.generation,
    specDigest: observerDigest(deployment.spec),
    image: selected,
  });
}

function appliedSelection(
  app: z.infer<typeof application>,
  target: z.infer<typeof FilesRolloutTarget>,
) {
  const state = app.status.operationState;
  const result = state.syncResult;
  const applied = result?.resources.filter(
    (resource) =>
      resource.group === "apps" &&
      resource.kind === "Deployment" &&
      resource.namespace === "media" &&
      resource.name === workerName,
  );
  return (
    app.operation === undefined &&
    state.phase === "Succeeded" &&
    state.finishedAt !== undefined &&
    Date.parse(state.finishedAt) >= Date.parse(state.startedAt) &&
    Date.parse(state.finishedAt) <= Date.now() &&
    app.status.sync.status === "Synced" &&
    app.status.sync.revision === target.revision &&
    result?.revision === target.revision &&
    observerDigest(result.source) === target.sourceDigest &&
    applied?.length === 1 &&
    applied[0]?.status === "Synced" &&
    applied[0].images?.length === 1 &&
    applied[0].images[0] === target.image
  );
}

/** No admission from Pod readiness alone. Recheck the selected sync around the executing image. */
export async function observeFilesRollout(
  request: ObserverRequest,
  signal: AbortSignal,
  proof: CanonicalMountEvidence | null,
) {
  const read = async () =>
    application.parse(await request(MEDIA_APPLICATION_PATH, signal));
  const app = await read();
  const readDeployment = async () =>
    request(
      "/apis/apps/v1/namespaces/media/deployments/media-media-files",
      signal,
    );
  const deployment = await readDeployment();
  const target = selection(app, deployment);
  if (target === null) return null;
  if (app.status.operationState.phase === "Running")
    return { target, accepted: false };
  if (!appliedSelection(app, target)) return null;
  // Argo can report a successful apply while Recreate still has zero ready
  // replicas. Capture that exact selection, but keep the interruption paused.
  if (app.status.health.status === "Progressing")
    return { target, accepted: false };
  if (app.status.health.status !== "Healthy") return null;
  if (proof === null) return { target, accepted: false };
  const { pod, replicaSetUid } = canonicalWorkerPod(
    ResourceSchema.parse(deployment),
    await readInventory(request, signal),
  );
  const statuses = z
    .tuple([
      z.object({
        name: z.literal("media-files"),
        ready: z.literal(true),
        imageID: image,
      }),
    ])
    .parse(pod.status["containerStatuses"]);
  if (
    statuses[0].imageID !== target.image ||
    !proof.mounts.every(
      (mount) =>
        mount.deploymentUid === target.deploymentUid &&
        mount.generation === target.generation &&
        mount.specDigest === target.specDigest &&
        mount.podUid === pod.metadata.uid &&
        mount.replicaSetUid === replicaSetUid &&
        mount.podSpecDigest === observerDigest(pod.spec),
    )
  )
    return null;
  const current = await read();
  if (
    !appliedSelection(current, target) ||
    current.status.health.status !== "Healthy" ||
    observerDigest(selection(current, await readDeployment())) !==
      observerDigest(target)
  )
    return null;
  return { target, accepted: true };
}
