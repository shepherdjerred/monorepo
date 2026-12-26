import * as k8s from "@kubernetes/client-node";
import { KubeConfig, type V1Job, type V1Pod } from "@kubernetes/client-node";
import {
  ContentRecoveryContextSchema,
  type ArtifactVersion,
  type DeploymentDetail,
} from "@shepherdjerred/delivery/contract";
import { stepRecipeOf } from "@shepherdjerred/delivery/model-contract";
import {
  FORUM_RECOVERY_ANNOTATIONS,
  FORUM_RECOVERY_IMAGE_ABI,
  FORUM_RECOVERY_IMAGE_LABEL,
} from "@shepherdjerred/ops-model/forum-recovery.ts";
import { forumNativeObservation } from "@shepherdjerred/ops-model/forum/native-observation.ts";
import { expect, test, vi } from "vitest";
import {
  argoApplicationRequest,
  DELIVERY_ENVIRONMENT_ANNOTATION,
} from "#lib/delivery/argo-client.ts";
import * as forumJobs from "#lib/delivery/content-recovery/forum-jobs.ts";
import { forumReleaseId } from "#lib/delivery/forum.ts";
import { renderApplication } from "#lib/delivery/model/application.ts";
import {
  forumDeployment,
  forumRecipe,
} from "#lib/delivery/model/forum-testing.ts";
import { digest } from "#lib/delivery/model/testing.ts";
import { model } from "#lib/k8s-model.ts";
import { deliveryOperationId } from "#lib/delivery/selection.ts";
import { inspectForumPrior } from "./content-delivery-recovery-forum-prior.ts";
import { checkpointOriginalForumReceipt } from "./content-delivery-recovery-forum-prior-argo.ts";
import { requireSameForumAssemblyLayers } from "./content-delivery-recovery-forum-prior-layers.ts";
import { requireForumPreMigration } from "./content-delivery-recovery-forum-prior-native.ts";
import { FORUM_STORAGE_PROOF } from "./content-delivery-recovery-forum-prior-storage.ts";

vi.mock("#lib/delivery/content-recovery/forum-jobs.ts", async (load) => ({
  ...(await load<typeof forumJobs>()),
  originalForumRecoveryJob: vi.fn(),
}));

vi.mock(import("#lib/delivery/argo-client.ts"), async (load) => ({
  ...(await load()),
  argoApplicationRequest: vi.fn(),
}));

function useKubernetesFixture(fetch: (request: Request) => Response) {
  const server = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch });
  const config = new KubeConfig();
  config.loadFromOptions({
    clusters: [
      { name: "fixture", server: server.url.origin, skipTLSVerify: true },
    ],
    users: [{ name: "fixture" }],
    contexts: [{ name: "fixture", cluster: "fixture", user: "fixture" }],
    currentContext: "fixture",
  });
  return {
    config,
    origin: server.url.origin,
    stop: async () => {
      await server.stop(true);
    },
  };
}

const current = forumDeployment(forumRecipe);
const image = current.versionSet.components["image:storm-forum"];
const bundle = current.versionSet.components["archive:forum-bundle"];
if (image === undefined || bundle === undefined)
  throw new Error("Forum fixture lacks its release");
const namespace = "storm-forum";
const imageReference = `${image.uri}@${image.digest}`;
const { digest: bundleDigest, version: bundleVersion } = bundle;
const bundleHash = bundleDigest.slice(7);
const bundlePath = `releases/${bundleHash}.zip`;
const intentId = "forum/test-guard";
const missingJournal =
  "error: Legacy Forum release has no native phase journal; inspect its retained original Job and use reviewed native repair, never remove markers or retry a migration blindly";

function container(name: string) {
  return model(k8s.V1Container, {
    name,
    image: imageReference,
    command: ["bun", "/opt/storm-forum/src/cli.ts", name],
  });
}

function failedRelease() {
  return model(k8s.V1Job, {
    metadata: model(k8s.V1ObjectMeta, {
      namespace,
      name: "original-forum-release",
      uid: crypto.randomUUID(),
    }),
    spec: model(k8s.V1JobSpec, {
      template: model(k8s.V1PodTemplateSpec, {
        spec: model(k8s.V1PodSpec, {
          restartPolicy: "Never",
          volumes: [],
          initContainers: [container("assemble")],
          containers: [
            model(k8s.V1Container, {
              name: "release",
              image: imageReference,
              command: ["bun", "/opt/storm-forum/src/cli.ts", "release"],
              env: [
                model(k8s.V1EnvVar, {
                  name: "FORUM_RECOVERY_INTENT_ID",
                  valueFrom: model(k8s.V1EnvVarSource, {
                    fieldRef: model(k8s.V1ObjectFieldSelector, {
                      fieldPath: `metadata.annotations['${FORUM_RECOVERY_ANNOTATIONS.intent}']`,
                    }),
                  }),
                }),
              ],
            }),
          ],
        }),
      }),
    }),
    status: model(k8s.V1JobStatus, {
      conditions: [
        model(k8s.V1JobCondition, { type: "Failed", status: "True" }),
      ],
    }),
  });
}

function jobReceipt(job: ReturnType<typeof failedRelease>) {
  return {
    namespace: job.metadata?.namespace,
    name: job.metadata?.name,
    uid: job.metadata?.uid,
    specFingerprint: forumJobs.forumJobFingerprint(job),
    requestId: "forum/fixture",
  };
}

function releasePod(
  job: V1Job,
  releaseState: "never-started" | "ran" | "repair",
) {
  const repair = releaseState === "repair";
  const base = { image: imageReference, ready: false, restartCount: 0 };
  return {
    metadata: {
      namespace,
      name: repair ? "repair-pod" : "original-pod",
      ownerReferences: [
        {
          apiVersion: "batch/v1",
          kind: "Job",
          name: job.metadata?.name,
          uid: job.metadata?.uid,
          controller: true,
        },
      ],
    },
    spec: job.spec?.template.spec,
    status: {
      phase: "Failed",
      initContainerStatuses: [
        {
          ...base,
          name: "assemble",
          imageID: imageReference,
          state: { terminated: { exitCode: repair ? 0 : 1 } },
        },
      ],
      containerStatuses: [
        {
          ...base,
          name: "release",
          imageID: repair ? imageReference : "",
          ...(releaseState === "ran"
            ? { containerID: "containerd://unexpected" }
            : {}),
          state: repair
            ? { terminated: { exitCode: 1 } }
            : { waiting: { reason: "PodInitializing" } },
        },
      ],
    },
  };
}

function receiptsFixture(
  scenario: "original" | "repair" | "ran" | "other-error" | "dns" | "s3-denied",
  additionalResponse?: (url: URL) => Response | undefined,
) {
  const original = failedRelease();
  const originalReceipt = jobReceipt(original);
  const context = ContentRecoveryContextSchema.parse({
    intent: {
      id: intentId,
      deploymentId: current.deployment.id,
      requestedBy: "operator",
      reason: "Observe unaltered native state",
      expectedEnvironmentGeneration: 1,
      snapshotFingerprint: "a".repeat(64),
      status: "pending",
      message: null,
      createdAt: current.deployment.createdAt,
      finishedAt: null,
      targetKind: "forum",
      nativeReceipts: [{ action: "original", receipt: originalReceipt }],
    },
    deployment: current,
    priorDeployment: null,
    expectedSettlements: { desired: "a".repeat(64) },
    recoveryHistory: [],
  });
  const originalEntry = context.intent.nativeReceipts[0];
  if (originalEntry === undefined) throw new Error("Expected original receipt");
  vi.mocked(forumJobs.originalForumRecoveryJob).mockResolvedValue({
    original,
    receipt: originalEntry.receipt,
  });
  const originalName = "original-forum-release";
  const jobs = new Map<string, V1Job>([[originalName, original]]);
  const pods = new Map<string, ReturnType<typeof releasePod>>([
    [
      originalName,
      releasePod(original, scenario === "ran" ? "ran" : "never-started"),
    ],
  ]);
  if (scenario === "repair" || scenario === "other-error") {
    const repair = forumJobs.forumRecoveryChild({
      original,
      receipt: originalEntry.receipt,
      intentId,
      action: "repair",
      attempt: 1,
    });
    const metadata = repair.metadata;
    if (metadata?.name === undefined)
      throw new Error("Expected named deterministic repair");
    const { name } = metadata;
    const uid = crypto.randomUUID();
    metadata.uid = uid;
    if (original.status !== undefined) repair.status = original.status;
    context.intent.nativeReceipts.push({
      action: "repair",
      receipt: {
        namespace,
        name,
        uid,
        specFingerprint: forumJobs.forumJobFingerprint(repair),
        requestId: "forum/repair",
      },
    });
    jobs.set(name, repair);
    pods.set(name, releasePod(repair, "repair"));
  }
  const s3Error =
    scenario === "dns"
      ? "DNSResolveFailed"
      : scenario === "s3-denied"
        ? "AccessDenied"
        : "ConnectionRefused";
  const kube = useKubernetesFixture((request) => {
    const url = new URL(request.url);
    const response = additionalResponse?.(url);
    if (response !== undefined) return response;
    if (url.pathname.endsWith("/log")) {
      return new Response(
        url.searchParams.get("container") === "release"
          ? scenario === "other-error"
            ? "error: migration started then failed"
            : `${missingJournal}\n`
          : `S3Error:\n path: "${bundlePath}",\n code: "${s3Error}"`,
      );
    }
    if (url.pathname.endsWith("/pods")) {
      const selector = url.searchParams.get("labelSelector");
      const items =
        selector?.startsWith("job-name=") === true
          ? [pods.get(selector.slice(9))]
          : [...pods.values()];
      return Response.json({ items });
    }
    const job = jobs.get(url.pathname.split("/").at(-1) ?? "");
    return job === undefined
      ? new Response(null, { status: 404 })
      : Response.json(job);
  });
  return { context, ...kube };
}

test.each([
  { scenario: "original", failed: false, expected: undefined },
  { scenario: "dns", failed: false, expected: undefined },
  {
    scenario: "s3-denied",
    failed: true,
    expected: "does not prove a pre-unpack archive connection or DNS failure",
  },
  {
    scenario: "repair",
    failed: false,
    expected: { metadata: { name: "repair-pod" } },
  },
  {
    scenario: "ran",
    failed: true,
    expected: "may have entered its migration process",
  },
  {
    scenario: "other-error",
    failed: true,
    expected: "does not prove the missing-journal guard",
  },
] as const)(
  "requires exact terminal native evidence for $scenario",
  async ({ scenario, failed, expected }) => {
    const { context, config, stop } = receiptsFixture(scenario);
    try {
      const checked = requireForumPreMigration(
        context,
        { namespace, image, bundle },
        config,
        async () => {
          throw new Error(
            "Unexpected command outside original Job verification",
          );
        },
      );
      if (failed) await expect(checked).rejects.toThrow(expected);
      else if (expected === undefined)
        await expect(checked).resolves.toBeUndefined();
      else await expect(checked).resolves.toMatchObject(expected);
    } finally {
      await stop();
    }
  },
);

const priorImage = {
  ...image,
  digest: digest("d"),
  sourceRevision: "d".repeat(40),
};
const priorReference = `${priorImage.uri}@${priorImage.digest}`;

function priorKubernetesResource(url: URL, replaced: boolean) {
  const name = url.pathname.split("/").at(-1);
  if (name === "readyz") return new Response("Forum ready");
  if (name === "storm-forum-web")
    return Response.json({
      metadata: { uid: "web" },
      spec: { replicas: 1 },
      status: { readyReplicas: 1 },
    });
  if (name === "storm-forum-database" && url.pathname.includes("/deployments/"))
    return Response.json({
      metadata: { uid: "database" },
      spec: {
        template: {
          spec: {
            volumes: [
              {
                name: "database",
                persistentVolumeClaim: { claimName: "storm-forum-database" },
              },
            ],
          },
        },
      },
    });
  if (name === "forum-replica")
    return Response.json({
      metadata: {
        uid: "replica",
        ownerReferences: [{ kind: "Deployment", uid: "web", controller: true }],
      },
    });
  if (url.pathname.includes("/persistentvolumeclaims/"))
    return Response.json({
      metadata: {
        name,
        uid: `claim/${name ?? "unknown"}`,
        resourceVersion: "1",
      },
      spec: { volumeName: `pv/${name ?? "unknown"}` },
      status: { phase: "Bound" },
    });
  if (url.searchParams.get("labelSelector") === "app=storm-forum,component=web")
    return Response.json({
      items: [
        {
          metadata: {
            uid: replaced ? "replacement" : "php-pod",
            name: "storm-forum-web-fixture",
            resourceVersion: "1",
            ownerReferences: [
              {
                kind: "ReplicaSet",
                name: "forum-replica",
                uid: "replica",
                controller: true,
              },
            ],
          },
          spec: {
            nodeName: "prior-node",
            containers: [{ name: "php", image: priorReference }],
            volumes: [
              {
                name: "files",
                persistentVolumeClaim: { claimName: "storm-forum-files" },
              },
            ],
          },
          status: {
            phase: "Running",
            conditions: [{ type: "Ready", status: "True" }],
            containerStatuses: [
              {
                name: "php",
                image: priorReference,
                imageID: priorReference,
                ready: true,
                state: { running: {} },
              },
            ],
          },
        },
      ],
    });
  return;
}

function priorAcceptance(origin: string) {
  const prior = forumDeployment(
    {
      ...forumRecipe,
      oracle: {
        probes: [{ url: `${origin}/readyz`, expectedStatus: 200 }],
        tests: [],
      },
    },
    [{ key: "step-forum-bundle", status: "running" }],
  );
  prior.deployment.id = "deployment/accepted-forum";
  prior.deployment.status = "succeeded";
  prior.environment.id = prior.deployment.environmentId;
  prior.versionSet.id = "version/accepted-forum";
  prior.versionSet.components["image:storm-forum"] = priorImage;
  const recipe = stepRecipeOf(prior.pipeline.definition, "forum-bundle");
  const stage = prior.stages[0];
  if (recipe === null || stage === undefined)
    throw new Error("Prior acceptance fixture lacks its native stage");
  stage.status = "succeeded";
  const rendered = renderApplication(prior, recipe);
  const operation = crypto.randomUUID();
  const record = {
    kind: "reconciliation" as const,
    deploymentId: prior.deployment.id,
    createdAt: prior.deployment.createdAt,
  };
  prior.evidence = [
    {
      ...record,
      id: "bundle-proof",
      operationId: stage.operationId,
      summary: `Owned operation ${operation} binds licensed bundle ${bundleDigest} (XenForo ${bundleVersion}) at ${rendered.revision}; release Job ${namespace}/storm-forum-release-${forumReleaseId(prior.deployment.id)} completed`,
    },
    {
      ...record,
      id: "operation-proof",
      operationId: operation,
      summary: "Owned operation finished with the exact source",
    },
  ];
  return { prior, recipe, rendered };
}

function currentArgo(
  failed: DeploymentDetail,
  selection: ReturnType<typeof priorAcceptance>,
  resources?: {
    kind: string;
    namespace?: string;
    name: string;
    status?: string;
    hookPhase?: string;
  }[],
) {
  const rendered = renderApplication(failed, selection.recipe);
  return {
    metadata: {
      name: namespace,
      uid: "app",
      annotations: { [DELIVERY_ENVIRONMENT_ANNOTATION]: failed.environment.id },
    },
    spec: { source: rendered.source },
    status: {
      history: [
        {
          id: 47,
          revision: selection.rendered.revision,
          source: selection.rendered.source,
        },
      ],
      operationState: {
        phase: "Failed",
        operation: {
          info: [
            {
              name: "ci.sjer.red/request-id",
              value: deliveryOperationId(failed.deployment.id),
            },
            { name: "ci.sjer.red/operation-id", value: crypto.randomUUID() },
          ],
        },
        syncResult: {
          revision: rendered.revision,
          resources: resources ?? [
            {
              kind: "Job",
              namespace,
              name: `storm-forum-release-${forumReleaseId(failed.deployment.id)}`,
              hookPhase: "Failed",
            },
          ],
        },
      },
    },
  };
}

test.each([
  { scenario: "exact prior", changed: false },
  { scenario: "replacement during probe", changed: true },
])(
  "independently inspects Forum Argo, prior workload, PVCs, PHP and HTTP for $scenario",
  async ({ changed }) => {
    let nativeReads = 0;
    const { context, config, origin, stop } = receiptsFixture(
      "original",
      (url) => priorKubernetesResource(url, changed && nativeReads === 1),
    );
    try {
      const selection = priorAcceptance(origin);
      const { prior } = selection;
      const { deployment: failed, intent } = context;
      failed.deployment.status = "failed";
      failed.deployment.recoveryRequired = true;
      failed.environment.id = failed.deployment.environmentId;
      failed.environment.acceptedDeploymentId = prior.deployment.id;
      failed.environment.acceptedVersionSetRevisionId = prior.versionSet.id;
      intent.dispatchBarrier = {
        adapter: "control-plane-dispatch-barrier/v1",
        deploymentUID: "producer",
        priorReplicas: 1,
        templateFingerprint: "a".repeat(64),
        podUIDs: ["producer-pod"],
        replicaSetUIDs: ["producer-rs"],
      };
      context.priorDeployment = prior;
      vi.mocked(argoApplicationRequest).mockResolvedValue(
        currentArgo(failed, selection),
      );
      const checked = inspectForumPrior(
        context,
        prior,
        config,
        async (argv) => {
          expect(argv).toEqual([
            "kubectl",
            "--context",
            "fixture",
            "--request-timeout=15s",
            "--namespace",
            namespace,
            "exec",
            "storm-forum-web-fixture",
            "--container",
            forumNativeObservation.container,
            "--",
            ...forumNativeObservation.command,
          ]);
          nativeReads++;
          return {
            stdout: JSON.stringify({
              schemaVersion: 1,
              state: "installed",
              xenforoVersion: bundleVersion,
              bundleSha256: bundleHash,
              maintenance: false,
              releaseLock: false,
            }),
            stderr: "",
          };
        },
      );
      await (changed
        ? expect(checked).rejects.toThrow("changed during fixed readback")
        : expect(checked).resolves.toEqual({
            observedAt: expect.any(String),
          }));
      expect(nativeReads).toBe(changed ? 1 : 2);
    } finally {
      await stop();
    }
  },
);

function configuration(
  artifact: ArtifactVersion,
  lastLayer: string,
  packageLayer = digest("a"),
) {
  return {
    os: "linux",
    architecture: "amd64",
    config: {
      Env: [`GIT_SHA=${artifact.sourceRevision}`],
      Labels: { [FORUM_RECOVERY_IMAGE_LABEL]: FORUM_RECOVERY_IMAGE_ABI },
    },
    rootfs: {
      type: "layers",
      diff_ids: [artifact.digest, packageLayer, lastLayer],
    },
    history: [
      { created_by: "earlier filesystem layer" },
      { created_by: "COPY packages/storm-forum /opt/storm-forum # buildkit" },
      { created_by: "configuration only", empty_layer: true },
      { created_by: "later filesystem layer" },
    ],
  };
}

test.each([
  {
    scenario: "matching",
    repairedArch: "amd64",
    priorLayer: "b",
    priorPackage: "a",
    error: undefined,
  },
  {
    scenario: "package layer changed with independent proof",
    repairedArch: "amd64",
    priorLayer: "b",
    priorPackage: "c",
    proof: "Forum assembly layers verified",
    error: undefined,
  },
  {
    scenario: "package layer changed without proof",
    repairedArch: "amd64",
    priorLayer: "b",
    priorPackage: "c",
    proof: "",
    error: "did not return proof",
  },
  {
    scenario: "later layer changed",
    repairedArch: "amd64",
    priorLayer: "d",
    priorPackage: "a",
    error: "different packaged history",
  },
  {
    scenario: "mismatched nodes",
    repairedArch: "arm64",
    priorLayer: "b",
    priorPackage: "a",
    error: "different native architectures",
  },
])(
  "compares the full packaged layer suffix on actual nodes ($scenario)",
  async ({ repairedArch, priorLayer, priorPackage, proof, error }) => {
    const { config, stop } = useKubernetesFixture((request) =>
      Response.json({
        status: {
          nodeInfo: {
            operatingSystem: "linux",
            architecture: request.url.endsWith("/repair-node")
              ? repairedArch
              : "amd64",
          },
        },
      }),
    );
    const pod: V1Pod = model(k8s.V1Pod, {
      spec: model(k8s.V1PodSpec, { nodeName: "repair-node", containers: [] }),
    });
    try {
      const checked = requireSameForumAssemblyLayers(
        config,
        { pod, image },
        { node: "prior-node", image: priorImage },
        async (argv) => {
          if (argv[0] === "python3") {
            expect(proof).toBeDefined();
            expect(argv[2]).toBe("amd64");
            expect(JSON.parse(argv[3] ?? "")).toMatchObject({
              candidate: { diffIds: [image.digest, digest("a"), digest("b")] },
              prior: { diffIds: [priorImage.digest, digest("c"), digest("b")] },
            });
            return { stdout: proof ?? "", stderr: "" };
          }
          const inspectedPrior = argv.includes(priorReference);
          const inspected = inspectedPrior ? priorImage : image;
          return {
            stdout: JSON.stringify(
              configuration(
                inspected,
                digest(inspectedPrior ? priorLayer : "b"),
                digest(inspectedPrior ? priorPackage : "a"),
              ),
            ),
            stderr: "",
          };
        },
      );
      await (error === undefined
        ? expect(checked).resolves.toBeUndefined()
        : expect(checked).rejects.toThrow(error));
    } finally {
      await stop();
    }
  },
);

function priorContextFixture(origin: string, withOriginalReceipt = false) {
  const selection = priorAcceptance(origin);
  const { prior } = selection;
  const failed = forumDeployment(forumRecipe);
  failed.deployment.status = "failed";
  failed.deployment.recoveryRequired = true;
  failed.environment.id = failed.deployment.environmentId;
  failed.environment.acceptedDeploymentId = prior.deployment.id;
  failed.environment.acceptedVersionSetRevisionId = prior.versionSet.id;
  const candidateJobName = `storm-forum-release-${forumReleaseId(failed.deployment.id)}`;
  const original = failedRelease();
  if (original.metadata !== undefined) {
    original.metadata.name = candidateJobName;
  }
  const context = ContentRecoveryContextSchema.parse({
    intent: {
      id: intentId,
      deploymentId: failed.deployment.id,
      requestedBy: "operator",
      reason: "Observe prior state after preflight or TTL-reaped Job (AI-1870)",
      expectedEnvironmentGeneration: 1,
      snapshotFingerprint: "a".repeat(64),
      status: "pending",
      message: null,
      createdAt: failed.deployment.createdAt,
      finishedAt: null,
      targetKind: "forum",
      nativeReceipts: withOriginalReceipt
        ? [
            {
              action: "original",
              receipt: {
                ...jobReceipt(original),
                requestId: failed.deployment.id,
              },
            },
          ]
        : [],
      dispatchBarrier: {
        adapter: "control-plane-dispatch-barrier/v1",
        deploymentUID: "producer",
        priorReplicas: 1,
        templateFingerprint: "a".repeat(64),
        podUIDs: ["producer-pod"],
        replicaSetUIDs: ["producer-rs"],
      },
    },
    deployment: failed,
    priorDeployment: prior,
    expectedSettlements: { desired: "a".repeat(64), prior: "b".repeat(64) },
    recoveryHistory: [],
  });
  return { context, failed, prior, selection, candidateJobName, original };
}

type StorageObservation = {
  releaseJournal?: boolean;
  historyFiles?: number;
  historyChanged?: number;
};

const candidateImage: ArtifactVersion = image;
const acceptedBundle: ArtifactVersion = bundle;

function healthyForumExec(storage: StorageObservation = {}) {
  return async (argv: readonly string[]) => {
    if (argv[0] === "docker")
      return {
        stdout: JSON.stringify(configuration(candidateImage, digest("b"))),
        stderr: "",
      };
    if (argv.includes(FORUM_STORAGE_PROOF))
      return {
        stdout: JSON.stringify({
          schemaVersion: 1,
          releaseJournal: false,
          historyFiles: 81,
          historyChanged: 0,
          ...storage,
        }),
        stderr: "",
      };
    return {
      stdout: JSON.stringify({
        schemaVersion: 1,
        state: "installed",
        xenforoVersion: bundleVersion,
        bundleSha256: bundleHash,
        maintenance: false,
        releaseLock: false,
      }),
      stderr: "",
    };
  };
}

/** Selects another licensed archive, as a XenForo upgrade does. */
function upgradeBundle(failed: DeploymentDetail) {
  const { origin } = acceptedBundle;
  if (origin.kind !== "licensed-bundle")
    throw new Error("Forum fixture lacks its licensed archive");
  failed.versionSet.components["archive:forum-bundle"] = {
    ...acceptedBundle,
    origin: { ...origin, xenforoVersion: "2.3.99" },
    digest: digest("e"),
    uri: `s3://storm-forum-releases/releases/${"e".repeat(64)}.zip`,
    version: "2.3.99",
  };
  failed.configuration.content["forum.xenforoVersion"] = "2.3.99";
}

function useAbsentJobKubeFixture(
  override?: (url: URL) => Response | undefined,
) {
  return useKubernetesFixture((request) => {
    const url = new URL(request.url);
    const priorRes = priorKubernetesResource(url, false);
    if (priorRes !== undefined) return priorRes;
    if (url.pathname.endsWith("/nodes/prior-node")) {
      return Response.json({
        status: {
          nodeInfo: { operatingSystem: "linux", architecture: "amd64" },
        },
      });
    }
    const custom = override?.(url);
    if (custom !== undefined) return custom;
    if (url.pathname.endsWith("/pods")) return Response.json({ items: [] });
    return new Response("Not Found", { status: 404 });
  });
}

test("accepts preflight / non-Job sync failure when no candidate Job exists and prior runtime matches (AI-1870)", async () => {
  const kube = useAbsentJobKubeFixture();
  try {
    const { context, failed, prior, selection } = priorContextFixture(
      kube.origin,
    );
    vi.mocked(argoApplicationRequest).mockResolvedValue(
      currentArgo(failed, selection, [
        {
          kind: "Certificate",
          namespace,
          name: "storm-forum-smtp-ca",
        },
      ]),
    );
    await expect(
      inspectForumPrior(context, prior, kube.config, async (argv) => {
        expect(argv[0]).toBe("kubectl");
        return healthyForumExec()(argv);
      }),
    ).resolves.toEqual({ observedAt: expect.any(String) });
  } finally {
    await kube.stop();
  }
});

test("accepts a sync refused before any request reached Argo when no candidate Job exists and prior runtime matches (INC-218)", async () => {
  const kube = useAbsentJobKubeFixture();
  try {
    const { context, failed, prior, selection } = priorContextFixture(
      kube.origin,
    );
    failed.stages = forumDeployment(forumRecipe, [
      { key: "step-apply-safety", status: "running" },
    ]).stages.map((stage) => ({
      ...stage,
      status: "succeeded" as const,
      startedAt: "2026-12-22T04:47:48.715Z",
    }));
    context.deployment = failed;
    const argo = currentArgo(failed, selection, []);
    const { revision, source } = selection.rendered;
    vi.mocked(argoApplicationRequest).mockResolvedValue({
      ...argo,
      status: {
        ...argo.status,
        operationState: {
          phase: "Succeeded",
          finishedAt: "2026-12-22T04:38:39Z",
          operation: { initiatedBy: { automated: true } },
          syncResult: { revision, source, resources: [] },
        },
      },
    });
    await expect(
      inspectForumPrior(context, prior, kube.config, healthyForumExec()),
    ).resolves.toEqual({ observedAt: expect.any(String) });
  } finally {
    await kube.stop();
  }
});

test.each([
  { scenario: "without an original receipt", receipt: false, upgrade: false },
  { scenario: "with a checkpointed receipt", receipt: true, upgrade: false },
  { scenario: "that selected a new archive", receipt: false, upgrade: true },
] as const)(
  "accepts a reaped failed candidate Job $scenario when storage proves its release never started (AI-1870, INC-258)",
  async ({ receipt, upgrade }) => {
    const kube = useAbsentJobKubeFixture();
    try {
      const { context, failed, prior, selection } = priorContextFixture(
        kube.origin,
        receipt,
      );
      if (upgrade) {
        upgradeBundle(failed);
        context.deployment = failed;
      }
      vi.mocked(forumJobs.originalForumRecoveryJob).mockRejectedValue(
        Object.assign(new Error("NotFound"), { code: 404 }),
      );
      vi.mocked(argoApplicationRequest).mockResolvedValue(
        currentArgo(failed, selection),
      );
      const proofs: (readonly string[])[] = [];
      await expect(
        inspectForumPrior(context, prior, kube.config, async (argv) => {
          if (argv.includes(FORUM_STORAGE_PROOF)) proofs.push(argv);
          return healthyForumExec()(argv);
        }),
      ).resolves.toEqual({ observedAt: expect.any(String) });
      expect(proofs).toHaveLength(1);
      expect(proofs[0]?.at(-1)).toBe(forumReleaseId(failed.deployment.id));
    } finally {
      await kube.stop();
    }
  },
);

test.each([
  {
    scenario: "its release journal exists",
    storage: { releaseJournal: true },
    error: "may have entered maintenance or migration",
  },
  {
    scenario: "stored history changed",
    storage: { historyChanged: 1 },
    error: "stored history differs",
  },
  {
    scenario: "no packaged history was compared",
    storage: { historyFiles: 0 },
    error: "stored history differs",
  },
] as const)(
  "rejects a reaped failed candidate Job when $scenario",
  async ({ storage, error }) => {
    const kube = useAbsentJobKubeFixture();
    try {
      const { context, failed, prior, selection } = priorContextFixture(
        kube.origin,
      );
      vi.mocked(argoApplicationRequest).mockResolvedValue(
        currentArgo(failed, selection),
      );
      await expect(
        inspectForumPrior(
          context,
          prior,
          kube.config,
          healthyForumExec(storage),
        ),
      ).rejects.toThrow(error);
    } finally {
      await kube.stop();
    }
  },
);

test("ignores an earlier release Job that the failed sync left unpruned (INC-258)", async () => {
  const kube = useAbsentJobKubeFixture();
  try {
    const { context, failed, prior, selection, candidateJobName } =
      priorContextFixture(kube.origin);
    vi.mocked(argoApplicationRequest).mockResolvedValue(
      currentArgo(failed, selection, [
        {
          kind: "Job",
          namespace,
          name: `storm-forum-release-${forumReleaseId(prior.deployment.id)}`,
          status: "PruneSkipped",
          hookPhase: "Succeeded",
        },
        {
          kind: "Job",
          namespace,
          name: candidateJobName,
          status: "Synced",
          hookPhase: "Failed",
        },
      ]),
    );
    await expect(
      inspectForumPrior(context, prior, kube.config, healthyForumExec()),
    ).resolves.toEqual({ observedAt: expect.any(String) });
  } finally {
    await kube.stop();
  }
});

test.each([
  {
    scenario: "Argo ran another release Job in the same sync",
    resources: (jobName: string) => [
      {
        kind: "Job",
        namespace,
        name: "storm-forum-release-unexpected",
        status: "Synced",
        hookPhase: "Succeeded",
      },
      { kind: "Job", namespace, name: jobName, hookPhase: "Failed" },
    ],
  },
  {
    scenario: "Argo candidate Job hookPhase Running",
    resources: (jobName: string) => [
      { kind: "Job", namespace, name: jobName, hookPhase: "Running" },
    ],
  },
  {
    scenario: "Argo candidate Job hookPhase Succeeded",
    resources: (jobName: string) => [
      { kind: "Job", namespace, name: jobName, hookPhase: "Succeeded" },
    ],
  },
  {
    scenario: "Argo mismatched Job name",
    resources: () => [
      {
        kind: "Job",
        namespace,
        name: "storm-forum-release-unexpected",
        hookPhase: "Failed",
      },
    ],
  },
] as const)(
  "rejects Forum prior recovery on $scenario",
  async ({ resources }) => {
    const kube = useAbsentJobKubeFixture();
    try {
      const { context, failed, prior, selection, candidateJobName } =
        priorContextFixture(kube.origin);
      vi.mocked(argoApplicationRequest).mockResolvedValue(
        currentArgo(failed, selection, resources(candidateJobName)),
      );
      await expect(
        inspectForumPrior(context, prior, kube.config, healthyForumExec()),
      ).rejects.toThrow("Forum Argo history differs");
    } finally {
      await kube.stop();
    }
  },
);

test("rejects preflight/reaped prior recovery when candidate Job still exists in Kubernetes", async () => {
  let candidateJobName = "";
  const activeJob = model(k8s.V1Job, {
    metadata: model(k8s.V1ObjectMeta, { namespace, name: "placeholder" }),
    status: model(k8s.V1JobStatus, { active: 1 }),
  });
  const kube = useAbsentJobKubeFixture((url) =>
    url.pathname.endsWith(`/jobs/${candidateJobName}`)
      ? Response.json(activeJob)
      : undefined,
  );
  try {
    const built = priorContextFixture(kube.origin);
    candidateJobName = built.candidateJobName;
    if (activeJob.metadata !== undefined) {
      activeJob.metadata.name = candidateJobName;
    }
    vi.mocked(argoApplicationRequest).mockResolvedValue(
      currentArgo(built.failed, built.selection, [
        { kind: "Certificate", namespace, name: "storm-forum-smtp-ca" },
      ]),
    );
    await expect(
      inspectForumPrior(
        built.context,
        built.prior,
        kube.config,
        healthyForumExec(),
      ),
    ).rejects.toThrow("still exists in Kubernetes");
  } finally {
    await kube.stop();
  }
});

test("rejects preflight/reaped prior recovery when an active Forum writer Pod is still running", async () => {
  const kube = useAbsentJobKubeFixture((url) =>
    url.pathname.endsWith("/pods") &&
    url.searchParams.get("labelSelector") ===
      "app=storm-forum,component=release"
      ? Response.json({
          items: [
            {
              metadata: { namespace, name: "live-release-pod" },
              status: { phase: "Running" },
            },
          ],
        })
      : undefined,
  );
  try {
    const { context, failed, prior, selection } = priorContextFixture(
      kube.origin,
    );
    vi.mocked(argoApplicationRequest).mockResolvedValue(
      currentArgo(failed, selection),
    );
    await expect(
      inspectForumPrior(context, prior, kube.config, healthyForumExec()),
    ).rejects.toThrow("remains live");
  } finally {
    await kube.stop();
  }
});

test("checkpointOriginalForumReceipt allows 404 only for inspect-prior and still fails for repair", async () => {
  const { context, config, stop } = receiptsFixture("original");
  try {
    vi.mocked(forumJobs.originalForumRecoveryJob).mockRejectedValue(
      Object.assign(new Error("NotFound"), { code: 404 }),
    );
    await expect(
      checkpointOriginalForumReceipt({
        base: "content-recovery/test",
        action: "inspect-prior",
        context,
        kubernetes: config,
        command: async () => ({ stdout: "", stderr: "" }),
      }),
    ).resolves.toBeUndefined();
    await expect(
      checkpointOriginalForumReceipt({
        base: "content-recovery/test",
        action: "repair",
        context,
        kubernetes: config,
        command: async () => ({ stdout: "", stderr: "" }),
      }),
    ).rejects.toThrow("NotFound");
  } finally {
    await stop();
  }
});
