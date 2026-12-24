import { z } from "zod";
import type {
  DeploymentDetail,
  WorkerVersion,
} from "@shepherdjerred/delivery/contract";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import {
  ManagedResourcesSchema,
  parseObject,
  type ManagedResource,
} from "homelab/scripts/argocd/argocd-apply-safety.ts";
import {
  SELECTED_PRUNE_LIMIT,
  type SelectedPrune,
} from "homelab/scripts/argocd/argocd-selected-prunes.ts";
import { ArgoResourceSchema } from "#lib/delivery/argocd-proof.ts";
import { requireRenderedSource } from "#lib/delivery/model/application-proof.ts";
import type { RenderedApplication } from "#lib/delivery/model/application.ts";
import {
  NativeResourceSchema,
  apiVersionPart,
  isOwnedExactObject,
  isZeroReplicaDeployment,
  type ArgoRead,
} from "#lib/delivery/stateless-prune-rules.ts";
import { deliveryWorkerPool, renderedWorkerPool } from "./worker-pool.ts";

const HOST_DEPLOYMENT = "apps/Deployment";
/** The objects the worker chart renders for one retained host. */
const HOST_KINDS = new Set([
  HOST_DEPLOYMENT,
  "/ServiceAccount",
  "/Service",
  "monitoring.coreos.com/ServiceMonitor",
]);
/** Every per-host object name carries `delivery-wf-retained-<first 12 of the Build ID>`. */
const HOST_TRACK = /(?:^|-)delivery-wf-retained-([a-f0-9]{12})(?:-|$)/u;
const BUILD_LABEL = "delivery.shepherdjerred.com/worker-build";

const HostBuild = z.object({
  spec: z.object({
    template: z.object({
      metadata: z.object({ labels: z.record(z.string(), z.string()) }),
    }),
  }),
});

/** Why an obsolete object, its whole host, or the whole Application is left alone. */
export type HostPruneRefusalReason =
  | "no-retired-host-in-pool"
  | "application-operation-not-settled"
  | "application-changed-during-proof"
  | "not-a-retained-host-object"
  | "build-not-retired-in-pool"
  | "still-rendered"
  | "not-the-exact-owned-object"
  | "deployment-not-at-zero-for-its-build"
  | "deployment-still-managed"
  | "deferred-to-a-later-sync";

export type RetiredHostPrune = {
  /** Every object of every proven host, in full; empty when nothing is proven. */
  selected: SelectedPrune[];
  /** Obsolete objects this Application holds, before any of them is pruned. */
  pending: { retainedHost: number; other: number };
  /** Each reason something stays, with how many objects and one example. */
  refused: {
    reason: HostPruneRefusalReason;
    objects: number;
    example: string | null;
  }[];
};

type Host = { track: string; resources: ManagedResource[] };

function kindOf(resource: ManagedResource): string {
  return `${resource.group ?? ""}/${resource.kind}`;
}

function trackOf(resource: ManagedResource): string | undefined {
  return HOST_KINDS.has(kindOf(resource))
    ? HOST_TRACK.exec(resource.name)?.[1]
    : undefined;
}

class Refusals {
  readonly #found = new Map<
    HostPruneRefusalReason,
    { objects: number; example: string | null }
  >();

  add(
    reason: HostPruneRefusalReason,
    resources: readonly ManagedResource[] = [],
  ) {
    const known = this.#found.get(reason);
    const first = resources[0];
    this.#found.set(reason, {
      objects: (known?.objects ?? 0) + resources.length,
      example:
        known?.example ??
        (first === undefined ? null : `${kindOf(first)} ${first.name}`),
    });
  }

  list(): RetiredHostPrune["refused"] {
    return [...this.#found].map(([reason, found]) => ({ reason, ...found }));
  }
}

function isSettled(observed: ReturnType<typeof requireRenderedSource>) {
  return (
    observed.operation == null &&
    !["Running", "Terminating"].includes(
      observed.status.operationState?.phase ?? "",
    )
  );
}

/**
 * Proves one retired host's obsolete objects, all or none: each is the exact
 * live object this Application tracks, with the UID Argo compared, and the
 * host's Deployment is at zero replicas for the retired build. A host whose
 * Deployment is already gone may still finish losing its other objects.
 */
async function proveHost(
  host: Host,
  context: {
    application: string;
    namespace: string;
    worker: WorkerVersion;
    managed: readonly ManagedResource[];
    seen: Set<string>;
    read: ArgoRead;
  },
): Promise<SelectedPrune[] | HostPruneRefusalReason> {
  const { application, namespace, worker, managed, seen, read } = context;
  if (
    !host.resources.some((resource) => kindOf(resource) === HOST_DEPLOYMENT) &&
    managed.some(
      (resource) =>
        kindOf(resource) === HOST_DEPLOYMENT &&
        trackOf(resource) === host.track,
    )
  )
    return "deployment-still-managed";
  const proven: SelectedPrune[] = [];
  for (const resource of host.resources) {
    const group = resource.group ?? "";
    const cached = NativeResourceSchema.parse(
      parseObject(resource.liveState, resource, "liveState"),
    );
    const query = new URLSearchParams({
      namespace,
      resourceName: resource.name,
      group,
      version: apiVersionPart(cached.apiVersion),
      kind: resource.kind,
    });
    const raw: unknown = JSON.parse(
      z
        .object({ manifest: z.string() })
        .parse(
          await read(
            `${encodeURIComponent(application)}/resource?${query.toString()}`,
          ),
        ).manifest,
    );
    const native = NativeResourceSchema.parse(raw);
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
    )
      return "not-the-exact-owned-object";
    if (
      kindOf(resource) === HOST_DEPLOYMENT &&
      (!isZeroReplicaDeployment(raw) ||
        HostBuild.safeParse(raw).data?.spec.template.metadata.labels[
          BUILD_LABEL
        ] !== worker.buildId)
    )
      return "deployment-not-at-zero-for-its-build";
    seen.add(native.metadata.uid);
    proven.push({
      group,
      kind: resource.kind,
      namespace,
      name: resource.name,
      uid: native.metadata.uid,
    });
  }
  return proven;
}

/** The hosts of the frozen pool an earlier retirement scaled to zero, by name track. */
function retiredWorkers(
  pool: NonNullable<ReturnType<typeof deliveryWorkerPool>>,
) {
  const kept = new Set(
    renderedWorkerPool(pool).versions.map((worker) => worker.buildId),
  );
  return new Map(
    pool.versions
      .filter((worker) => !kept.has(worker.buildId))
      .map((worker) => [worker.buildId.slice(0, 12), worker]),
  );
}

/** Obsolete objects by retained host; everything else is refused here. */
function obsoleteHosts(
  obsolete: readonly ManagedResource[],
  context: {
    namespace: string;
    desired: ReadonlySet<string>;
    refusals: Refusals;
  },
): Host[] {
  const { namespace, desired, refusals } = context;
  const hosts = new Map<string, ManagedResource[]>();
  for (const resource of obsolete) {
    const track =
      resource.namespace === namespace ? trackOf(resource) : undefined;
    if (track === undefined)
      refusals.add("not-a-retained-host-object", [resource]);
    else hosts.set(track, [...(hosts.get(track) ?? []), resource]);
  }
  return [...hosts]
    .toSorted(([left], [right]) => left.localeCompare(right))
    .flatMap(([track, resources]) => {
      if (!resources.some((resource) => desired.has(resource.name)))
        return [{ track, resources }];
      refusals.add("still-rendered", resources);
      return [];
    });
}

/** The frozen pool and its hosts' namespace, when `application` runs them. */
function workerHosts(detail: DeploymentDetail, application: string) {
  const pool = deliveryWorkerPool(detail);
  const host = pool?.versions[0]?.host;
  if (pool === undefined || host === undefined) return null;
  const allowed =
    pool.target === "central"
      ? ["temporal", "temporal-workers"]
      : [host.application];
  return allowed.includes(application)
    ? { retired: retiredWorkers(pool), namespace: host.kubernetesNamespace }
    : null;
}

/** Whole proven hosts, up to one operation's limit; the rest is refused or deferred. */
async function selectProvenHosts(
  hosts: readonly Host[],
  refusals: Refusals,
  context: Omit<Parameters<typeof proveHost>[1], "worker" | "seen"> & {
    retired: ReadonlyMap<string, WorkerVersion>;
  },
): Promise<SelectedPrune[]> {
  const selected: SelectedPrune[] = [];
  const seen = new Set<string>();
  for (const host of hosts) {
    const worker = context.retired.get(host.track);
    if (worker === undefined) {
      refusals.add("build-not-retired-in-pool", host.resources);
      continue;
    }
    if (selected.length + host.resources.length > SELECTED_PRUNE_LIMIT) {
      refusals.add("deferred-to-a-later-sync", host.resources);
      continue;
    }
    const proof = await proveHost(host, { ...context, worker, seen });
    if (typeof proof === "string") refusals.add(proof, host.resources);
    else selected.push(...proof);
  }
  return selected;
}

/**
 * The obsolete objects a worker Application's prune-only sync may delete. The
 * rendered pool leaves out every host an earlier retirement scaled to zero, so
 * Argo marks their objects for pruning. A host is selected only when the
 * frozen pool holds its build retired and `proveHost` proves every one of its
 * obsolete objects. Every other obsolete object stays prune-pending and is
 * reported with its reason, so one unrelated object no longer holds the rest.
 * Null when `rendered` is not a worker rollout's Application.
 */
export async function provenRetiredHostPrunes(
  detail: DeploymentDetail,
  rendered: Pick<
    RenderedApplication,
    "name" | "environmentId" | "revision" | "source"
  >,
  read: ArgoRead,
): Promise<RetiredHostPrune | null> {
  const hosts = workerHosts(detail, rendered.name);
  if (hosts === null) return null;
  const { retired, namespace } = hosts;

  const refusals = new Refusals();
  const pending = { retainedHost: 0, other: 0 };
  const nothing = (reason: HostPruneRefusalReason): RetiredHostPrune => {
    refusals.add(reason);
    return { selected: [], pending, refused: refusals.list() };
  };
  if (retired.size === 0) return nothing("no-retired-host-in-pool");

  const app = encodeURIComponent(rendered.name);
  const before = requireRenderedSource(
    await read(`${app}?refresh=hard`),
    rendered,
  );
  if (!isSettled(before)) return nothing("application-operation-not-settled");
  const desired = new Set(
    z
      .object({ manifests: z.array(z.string()) })
      .parse(
        await read(
          `${app}/manifests?revision=${encodeURIComponent(rendered.revision)}`,
        ),
      )
      .manifests.map(
        (manifest) =>
          ArgoResourceSchema.parse(JSON.parse(manifest)).metadata.name,
      ),
  );
  const managed = ManagedResourcesSchema.parse(
    await read(`${app}/managed-resources`),
  ).items;
  const obsolete = managed.filter(
    (resource) =>
      parseObject(resource.liveState, resource, "liveState") !== null &&
      parseObject(resource.targetState, resource, "targetState") === null,
  );
  for (const resource of obsolete)
    pending[trackOf(resource) === undefined ? "other" : "retainedHost"]++;

  const selected = await selectProvenHosts(
    obsoleteHosts(obsolete, { namespace, desired, refusals }),
    refusals,
    { application: rendered.name, namespace, retired, managed, read },
  );

  const after = requireRenderedSource(await read(app), rendered);
  if (
    !isSettled(after) ||
    after.metadata.uid !== before.metadata.uid ||
    canonicalJson(after.spec) !== canonicalJson(before.spec) ||
    canonicalJson(after.status.operationState ?? null) !==
      canonicalJson(before.status.operationState ?? null)
  )
    return nothing("application-changed-during-proof");
  return { selected, pending, refused: refusals.list() };
}
