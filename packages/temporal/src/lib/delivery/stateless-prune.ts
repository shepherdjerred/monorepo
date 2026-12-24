import { z } from "zod";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import {
  ManagedResourcesSchema,
  parseObject,
  type ManagedResource,
} from "homelab/scripts/argocd/argocd-apply-safety.ts";
import { ArgoResourceSchema } from "#lib/delivery/argocd-proof.ts";
import type { RetiredRouteRelease } from "#lib/delivery/retired-route-prune.ts";
import { workerApplicationResources } from "#lib/delivery/workers/worker-hosts.ts";
import {
  ApplicationSchema,
  DEPLOYMENT_GVK,
  JOB_GVK,
  NativeResourceSchema,
  OwnedPodSchema,
  STATELESS_DIRECT_GVKS,
  apiGroup,
  apiVersionPart,
  gvkKey,
  isOwnedExactObject,
  isSettledApplication,
  isTerminalJob,
  isZeroReplicaDeployment,
  makeStatelessRefusal,
  targetKey,
  type ArgoRead,
  type StatelessPruneCandidate,
  type StatelessPruneEvaluation,
  type StatelessPruneRefusal,
} from "./stateless-prune-rules.ts";

async function verifyObsoleteCandidate(input: {
  application: string;
  appPath: string;
  resource: ManagedResource;
  desiredKeys: ReadonlySet<string>;
  read: ArgoRead;
  seen: Set<string>;
  loadPods: () => Promise<readonly z.infer<typeof OwnedPodSchema>[]>;
}): Promise<
  | { ok: true; candidate: StatelessPruneCandidate }
  | { ok: false; refusal: StatelessPruneRefusal }
> {
  const { application, appPath, resource, desiredKeys, read, seen, loadPods } =
    input;
  const group = resource.group ?? "";
  const gvk = gvkKey(group, resource.kind);

  if (
    gvk !== DEPLOYMENT_GVK &&
    gvk !== JOB_GVK &&
    !STATELESS_DIRECT_GVKS.has(gvk)
  ) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "disallowed-gvk",
        `${gvk} is not in the stateless prune allowlist`,
      ),
    };
  }

  const namespace = resource.namespace;
  if (namespace === undefined || namespace === "") {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "missing-namespace",
        `${gvk} ${resource.name} has no namespace; cluster-scoped pruning is refused`,
      ),
    };
  }

  if (
    desiredKeys.has(targetKey(group, resource.kind, namespace, resource.name))
  ) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "present-in-target-render",
        `${gvk} ${namespace}/${resource.name} is still present in the rendered target chart revision`,
      ),
    };
  }

  const cachedParsed = NativeResourceSchema.safeParse(
    parseObject(resource.liveState, resource, "liveState"),
  );
  if (!cachedParsed.success) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "invalid-live-state",
        `${gvk} ${namespace}/${resource.name} cached liveState is malformed`,
      ),
    };
  }
  const cached = cachedParsed.data;

  const query = new URLSearchParams({
    namespace,
    resourceName: resource.name,
    group,
    version: apiVersionPart(cached.apiVersion),
    kind: resource.kind,
  });
  const nativeEnvelope = z
    .object({ manifest: z.string() })
    .safeParse(await read(`${appPath}/resource?${query.toString()}`));
  if (!nativeEnvelope.success) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "invalid-live-state",
        `${gvk} ${namespace}/${resource.name} native resource read failed`,
      ),
    };
  }
  const rawNative: unknown = JSON.parse(nativeEnvelope.data.manifest);
  const nativeParsed = NativeResourceSchema.safeParse(rawNative);
  if (!nativeParsed.success) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "invalid-live-state",
        `${gvk} ${namespace}/${resource.name} native manifest is malformed`,
      ),
    };
  }
  const native = nativeParsed.data;

  if (
    !isOwnedExactObject({
      application,
      group,
      kind: resource.kind,
      namespace,
      name: resource.name,
      native,
      cached,
      seen,
    })
  ) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "not-owned-or-unclean-lifecycle",
        `${gvk} ${namespace}/${resource.name} failed ownership, UID, or lifecycle proof`,
      ),
    };
  }

  if (gvk === DEPLOYMENT_GVK && !isZeroReplicaDeployment(rawNative)) {
    return {
      ok: false,
      refusal: makeStatelessRefusal(
        resource,
        "non-zero-deployment",
        `Deployment ${namespace}/${resource.name} is not scaled to zero replicas`,
      ),
    };
  }

  if (gvk === JOB_GVK) {
    const pods = await loadPods();
    if (!isTerminalJob(rawNative, native.metadata.uid, pods)) {
      return {
        ok: false,
        refusal: makeStatelessRefusal(
          resource,
          "non-terminal-job",
          `Job ${namespace}/${resource.name} is not terminal with all owned pods finished`,
        ),
      };
    }
  }

  seen.add(native.metadata.uid);
  return {
    ok: true,
    candidate: {
      group,
      kind: resource.kind,
      namespace,
      name: resource.name,
      uid: native.metadata.uid,
    },
  };
}

const CHANGED_DURING_PROOF: StatelessPruneEvaluation = {
  allowed: false,
  reason: "application-changed-during-proof",
  candidates: [],
  refused: [],
};

/**
 * Evaluates whether every obsolete (`requiresPruning`) managed resource of
 * `release` is provably stateless, absent from the exact rendered target chart
 * revision, owned by this Application, and safe to prune (AI-855).
 *
 * Fail-closed: if ANY obsolete resource is stateful, unknown, non-zero,
 * non-terminal, still present in the rendered target chart, or fails ownership
 * / TOCTOU stability checks, pruning is refused (`allowed: false`).
 */
export async function evaluateStatelessPrune(
  release: RetiredRouteRelease,
  read: ArgoRead,
): Promise<StatelessPruneEvaluation> {
  const appPath = encodeURIComponent(release.application);
  const beforeRaw = await read(`${appPath}?refresh=hard`);
  const beforeParsed = ApplicationSchema.safeParse(beforeRaw);
  if (!beforeParsed.success) {
    return {
      allowed: false,
      reason: "application-read-invalid",
      candidates: [],
      refused: [],
    };
  }
  const frozen = beforeParsed.data;
  if (!isSettledApplication(frozen)) {
    return {
      allowed: false,
      reason: "application-operation-not-settled",
      candidates: [],
      refused: [],
    };
  }

  let expectedSource: unknown;
  try {
    expectedSource = release.source(beforeRaw);
  } catch {
    return {
      allowed: false,
      reason: "application-source-mismatch",
      candidates: [],
      refused: [],
    };
  }
  if (canonicalJson(expectedSource) !== canonicalJson(frozen.spec.source)) {
    return {
      allowed: false,
      reason: "application-source-mismatch",
      candidates: [],
      refused: [],
    };
  }

  const managed = ManagedResourcesSchema.parse(
    await read(`${appPath}/managed-resources`),
  ).items;
  const obsolete = managed.filter(
    (resource) =>
      parseObject(resource.liveState, resource, "liveState") !== null &&
      parseObject(resource.targetState, resource, "targetState") === null,
  );
  if (obsolete.length === 0) {
    return {
      allowed: false,
      reason: "no-obsolete-resources",
      candidates: [],
      refused: [],
    };
  }

  const defaultNamespace =
    release.namespace ?? frozen.spec.destination.namespace;
  const desiredManifests = z
    .object({ manifests: z.array(z.string()) })
    .parse(
      await read(
        `${appPath}/manifests?revision=${encodeURIComponent(release.revision)}`,
      ),
    )
    .manifests.map((manifest) =>
      ArgoResourceSchema.parse(JSON.parse(manifest)),
    );
  const desiredKeys = new Set(
    desiredManifests.map((target) =>
      targetKey(
        apiGroup(target.apiVersion),
        target.kind,
        target.metadata.namespace ?? defaultNamespace,
        target.metadata.name,
      ),
    ),
  );

  let cachedPods: readonly z.infer<typeof OwnedPodSchema>[] | undefined;
  const loadPods = async () => {
    if (cachedPods === undefined) {
      const rawPods = await workerApplicationResources(
        release.application,
        "Pod",
        read,
      );
      cachedPods = rawPods.map((pod) => OwnedPodSchema.parse(pod));
    }
    return cachedPods;
  };

  const seen = new Set<string>();
  const candidates: StatelessPruneCandidate[] = [];
  const refused: StatelessPruneRefusal[] = [];
  for (const resource of obsolete) {
    const verdict = await verifyObsoleteCandidate({
      application: release.application,
      appPath,
      resource,
      desiredKeys,
      read,
      seen,
      loadPods,
    });
    if (verdict.ok) {
      candidates.push(verdict.candidate);
    } else {
      refused.push(verdict.refusal);
    }
  }

  if (refused.length > 0) {
    return {
      allowed: false,
      reason: `refused-${refused[0]?.reason ?? "unknown"}`,
      candidates,
      refused,
    };
  }

  const afterRaw = await read(appPath);
  const afterParsed = ApplicationSchema.safeParse(afterRaw);
  if (!afterParsed.success || !isSettledApplication(afterParsed.data)) {
    return CHANGED_DURING_PROOF;
  }
  try {
    release.source(afterRaw);
  } catch {
    return CHANGED_DURING_PROOF;
  }
  if (
    afterParsed.data.metadata.uid !== frozen.metadata.uid ||
    canonicalJson(afterParsed.data.spec) !== canonicalJson(frozen.spec)
  ) {
    return CHANGED_DURING_PROOF;
  }

  return {
    allowed: true,
    candidates,
    refused: [],
  };
}

/** Why a sync leaves obsolete objects unpruned, for the caller to log. */
export type StatelessPruneDecline = {
  reason: string;
  /** Objects that passed their own proof but wait on the refused ones. */
  proven: number;
  /** Refused objects, counted by reason and kind. */
  refused: Record<string, number>;
};

function declineOf(
  evaluation: Extract<StatelessPruneEvaluation, { allowed: false }>,
): StatelessPruneDecline {
  const refused: Record<string, number> = {};
  for (const { reason, group, kind } of evaluation.refused) {
    const key = `${reason} ${gvkKey(group, kind)}`;
    refused[key] = (refused[key] ?? 0) + 1;
  }
  return {
    reason: evaluation.reason,
    proven: evaluation.candidates.length,
    refused,
  };
}

/**
 * Boolean sync-prune guard for Delivery model syncs (AI-855).
 *
 * Fail-closed and non-blocking: returns `true` ONLY when
 * {@link evaluateStatelessPrune} proves every obsolete object is allowlisted
 * stateless, absent from the rendered target chart revision, owned by this
 * Application, and the Application remained stable across the proof. Any
 * refusal or read/parse failure returns `false`, leaving the sync unpruned,
 * and tells `onDecline` why.
 */
export async function statelessObjectSyncPrunes(
  release: RetiredRouteRelease,
  read: ArgoRead,
  onDecline: (decline: StatelessPruneDecline) => void,
): Promise<boolean> {
  let evaluation: StatelessPruneEvaluation;
  try {
    evaluation = await evaluateStatelessPrune(release, read);
  } catch (error) {
    onDecline({
      reason: `proof-failed: ${error instanceof Error ? error.message : String(error)}`,
      proven: 0,
      refused: {},
    });
    return false;
  }
  if (!evaluation.allowed && evaluation.reason !== "no-obsolete-resources")
    onDecline(declineOf(evaluation));
  return evaluation.allowed;
}
