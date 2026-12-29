import { DELIVERY_ENVIRONMENT_ANNOTATION } from "#delivery-ownership";
import { z } from "zod";
import { parseObject, type ManagedResource } from "./argocd-apply-safety.ts";
import type { SyncOperationResource } from "./argocd-manifest-overrides.ts";
import {
  MEDIA_INGRESS_PRUNE_FLAG,
  mediaIngressPruneInfo,
  mediaIngressPruningOption,
  mediaIngressSourceHash,
  MediaPruneOperationInfo,
  parseMediaIngressPruning,
  type MediaIngressPruning,
  type PruneFlagScope,
} from "./argocd-media-ingress-prunes.ts";

/**
 * A prune-only sync of an exact, already proven set of obsolete objects.
 *
 * Argo's `prune: true` deletes every obsolete object the operation covers, so
 * an unrelated one can stay prune-pending only when the operation names the
 * objects it covers (`operation.sync.resources`). Argo runs no hook and writes
 * no history entry for such an operation, so it can follow a full sync of the
 * same request and revision but never replace it.
 */
export const SELECTED_PRUNE_FLAG = "--prune-selected";

/**
 * Argo stores the selection in the Application twice and the result once, and
 * Linux caps one argument at 128 KiB. This keeps both far from their limits.
 */
export const SELECTED_PRUNE_LIMIT = 200;

const SelectedPrune = z.strictObject({
  group: z.string(),
  kind: z.string().min(1),
  namespace: z.string().min(1),
  name: z.string().min(1),
  uid: z.string().min(1),
});
export type SelectedPrune = z.infer<typeof SelectedPrune>;

function identity(resource: {
  group?: string | undefined;
  kind: string;
  namespace?: string | undefined;
  name: string;
}): string {
  return `${resource.group ?? ""}/${resource.kind} ${resource.namespace ?? ""}/${resource.name}`;
}

const SelectedPrunes = z
  .array(SelectedPrune)
  .min(1)
  .max(SELECTED_PRUNE_LIMIT)
  .refine(
    (selected) =>
      selected.length ===
      new Set(selected.map((resource) => identity(resource))).size,
    "a selected prune is named twice",
  )
  .refine(
    (selected) => selected.every(({ kind }) => kind !== "Application"),
    "an Application is never pruned by selection",
  );

export function parseSelectedPrunes(value: string): SelectedPrune[] {
  return SelectedPrunes.parse(JSON.parse(value));
}

/** Selected pruning follows an owned full sync, so it carries that sync's exact identity. */
export function selectedPrunesOption(
  raw: string,
  argv: readonly string[],
  scope: PruneFlagScope,
): SelectedPrune[] {
  if (
    scope.app === "apps" ||
    scope.revision === undefined ||
    scope.requestId === undefined ||
    scope.recoveryFile !== undefined ||
    ["--prune", "--terminate-after-applied", MEDIA_INGRESS_PRUNE_FLAG].some(
      (name) => argv.includes(name),
    )
  )
    throw new Error(
      `${SELECTED_PRUNE_FLAG} requires a child Application, an exact --revision and --request-id, and no other sync mode`,
    );
  return parseSelectedPrunes(raw);
}

export function selectedPruneResources(
  selected: readonly SelectedPrune[],
): SyncOperationResource[] {
  return selected.map(({ group, kind, namespace, name }) => ({
    group,
    kind,
    namespace,
    name,
  }));
}

const LiveObject = z.object({
  metadata: z.object({
    uid: z.string(),
    annotations: z.object({ "argocd.argoproj.io/tracking-id": z.string() }),
  }),
});

/**
 * The last check before the operation is requested: in the fresh managed list,
 * scoped to the exact revision, every selected object is still live with the
 * proven UID, tracked by this Application and absent from the render.
 */
export function assertSelectedPruneInventory(
  application: string,
  selected: readonly SelectedPrune[],
  scoped: readonly ManagedResource[],
): void {
  const managed = Map.groupBy(scoped, identity);
  for (const wanted of selected) {
    const name = identity(wanted);
    const matches = managed.get(name) ?? [];
    const [resource] = matches;
    if (resource === undefined || matches.length !== 1)
      throw new Error(`Selected prune ${name} is not one managed resource`);
    if (parseObject(resource.targetState, resource, "targetState") !== null)
      throw new Error(`Selected prune ${name} is still rendered`);
    const live = LiveObject.safeParse(
      parseObject(resource.liveState, resource, "liveState"),
    );
    if (
      !live.success ||
      live.data.metadata.uid !== wanted.uid ||
      live.data.metadata.annotations["argocd.argoproj.io/tracking-id"] !==
        `${application}:${wanted.group}/${wanted.kind}:${wanted.namespace}/${wanted.name}`
    )
      throw new Error(`Selected prune ${name} changed after its proof`);
  }
}

const MediaIngressPruneApplication = z.object({
  metadata: z.object({
    name: z.literal("media"),
    uid: z.string().min(1),
    annotations: z.object({
      [DELIVERY_ENVIRONMENT_ANNOTATION]: z.literal("streambot/prod"),
    }),
  }),
  spec: z.object({
    source: z
      .object({
        repoURL: z.string(),
        chart: z.string().optional(),
        targetRevision: z.string().min(1),
      })
      .loose(),
    destination: z.object({ namespace: z.literal("media") }),
  }),
});

function completedMediaIngressPrune(options: {
  readonly application: Record<string, unknown>;
  readonly baseline: {
    readonly hasLiveOperation: boolean;
    readonly requestId: string | null;
    readonly phase: string;
    readonly operationId: string | null;
    readonly state: Record<string, unknown>;
  };
  readonly revision: string;
  readonly requestId: string;
  readonly expected?: MediaIngressPruning | undefined;
}): boolean {
  const { application, baseline, revision, requestId, expected } = options;
  if (baseline.hasLiveOperation || baseline.requestId !== requestId)
    return false;
  const { operation } = MediaPruneOperationInfo.parse(baseline.state);
  const raw = mediaIngressPruneInfo(operation.info);
  if (raw === undefined) return false;
  const proof = parseMediaIngressPruning(raw);
  const current = MediaIngressPruneApplication.parse(application);
  const result = z
    .object({ revision: z.string() })
    .safeParse(baseline.state["syncResult"]);
  if (
    baseline.phase !== "Succeeded" ||
    baseline.operationId === null ||
    !result.success ||
    result.data.revision !== revision ||
    current.spec.source.targetRevision !== revision ||
    current.metadata.uid !== proof.applicationUid ||
    mediaIngressSourceHash(current.spec.source) !== proof.sourceHash ||
    (expected !== undefined &&
      JSON.stringify(expected) !== JSON.stringify(proof))
  ) {
    throw new Error(
      "Owned Media ingress prune does not match its completed scope",
    );
  }
  return true;
}

function selectedPruneIdentities(
  selectedPrunes: readonly SelectedPrune[] | undefined,
):
  | {
      readonly desired: ReadonlySet<string>;
      readonly pruned: ReadonlySet<string>;
      readonly selective: true;
    }
  | undefined {
  if (selectedPrunes === undefined) return undefined;
  const identities = selectedPruneResources(selectedPrunes).map(
    ({ group, kind, name }) => JSON.stringify([group, kind, name]),
  );
  const unique = new Set(identities);
  if (unique.size !== identities.length) {
    throw new Error(
      "Sync operation contains duplicate group/kind/name identities",
    );
  }
  return { desired: new Set(), pruned: unique, selective: true };
}

function managedPruneOptions(
  argv: string[],
  readFlag: (argv: string[], name: string) => string | undefined,
  scope: PruneFlagScope,
): {
  prune: boolean;
  resources?: readonly SyncOperationResource[];
  expectedMediaPrunes?: MediaIngressPruning;
  selectedPrunes?: readonly SelectedPrune[];
} {
  const media = readFlag(argv, MEDIA_INGRESS_PRUNE_FLAG.slice(2));
  const selected = readFlag(argv, SELECTED_PRUNE_FLAG.slice(2));
  if (selected !== undefined) {
    const selectedPrunes = selectedPrunesOption(selected, argv, scope);
    return {
      prune: true,
      selectedPrunes,
      resources: selectedPruneResources(selectedPrunes),
    };
  }
  const prune = argv.includes("--prune");
  return media === undefined
    ? { prune }
    : {
        prune,
        expectedMediaPrunes: mediaIngressPruningOption(media, argv, scope),
      };
}

type CancelObs = {
  readonly hasLiveOperation: boolean;
  readonly liveOperationId: string | null;
  readonly liveRequestId: string | null;
  readonly liveRevision: string | undefined;
  readonly liveReleasePhase: "stage" | "batch" | "prune" | "child" | undefined;
  readonly operationId: string | null;
  readonly phase: string;
  readonly requestId: string | null;
  readonly revision: string | undefined;
  readonly releasePhase: "stage" | "batch" | "prune" | "child" | undefined;
  readonly startedAt: string | undefined;
  readonly state: Record<string, unknown>;
};

async function cancelOwnedRootPrune(options: {
  authority: {
    requestId: string;
    revision: string;
    authorize: () => Promise<unknown>;
  };
  timeoutSeconds: number;
  token: string;
  waitDeps: {
    readonly getApplication: (
      appName: string,
      token: string,
    ) => Promise<Record<string, unknown>>;
    readonly requestOperationTermination: (
      appName: string,
      token: string,
    ) => Promise<
      { readonly ok: true } | { readonly detail: string; readonly ok: false }
    >;
    readonly waitForOperationToClear: (options: {
      readonly appName: string;
      readonly token: string;
      readonly requestId: string;
      readonly revision: string | undefined;
      readonly operationId: string | null;
      readonly startedAt: string | undefined;
      readonly timeoutSeconds: number;
    }) => Promise<void>;
    readonly operationInspector: {
      readonly observeOperation: (app: Record<string, unknown>) => CancelObs;
      readonly liveOperationMatches: (
        op: CancelObs,
        filter: {
          readonly requestId: string;
          readonly revision: string | undefined;
          readonly releasePhase?: "stage" | "batch" | "prune" | "child";
        },
      ) => boolean;
      readonly assertActiveFinalRootPrune: (
        app: Record<string, unknown>,
        obs: CancelObs,
      ) => void;
      readonly activeOperationRequestMismatch: (
        app: Record<string, unknown>,
        options: { readonly prune: boolean },
      ) => string | null;
      readonly requireLiveOperationId: (
        op: CancelObs,
        appName: string,
      ) => string;
    };
  };
}): Promise<void> {
  const { authority, timeoutSeconds, token, waitDeps } = options;
  const { operationInspector } = waitDeps;
  await authority.authorize();
  const application = await waitDeps.getApplication("apps", token);
  const current = operationInspector.observeOperation(application);
  if (
    !operationInspector.liveOperationMatches(current, {
      requestId: authority.requestId,
      revision: authority.revision,
      releasePhase: "prune",
    })
  ) {
    throw new Error(
      "Root prune cancellation requires this authority's exact live request and revision",
    );
  }
  operationInspector.assertActiveFinalRootPrune(application, current);
  const mismatch = operationInspector.activeOperationRequestMismatch(
    application,
    { prune: true },
  );
  if (mismatch !== null)
    throw new Error(`Root prune cancellation refuses ${mismatch}`);
  const operationId = operationInspector.requireLiveOperationId(
    current,
    "apps",
  );
  await authority.authorize();
  const response = await waitDeps.requestOperationTermination("apps", token);
  if (!response.ok)
    throw new Error(`Owned root prune cancellation failed: ${response.detail}`);
  await waitDeps.waitForOperationToClear({
    appName: "apps",
    token,
    requestId: authority.requestId,
    revision: authority.revision,
    operationId,
    startedAt: current.startedAt,
    timeoutSeconds,
  });
  console.log(
    "Cancelled owned root prune; apply verification and fresh release completion remain required",
  );
}

export const selectedPruneCli = {
  MediaIngressPruneApplication,
  completedMediaIngressPrune,
  selectedPruneIdentities,
  managedPruneOptions,
  cancelOwnedRootPrune,
} as const;
