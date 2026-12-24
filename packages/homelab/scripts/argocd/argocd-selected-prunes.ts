import { z } from "zod";
import { parseObject, type ManagedResource } from "./argocd-apply-safety.ts";
import type { SyncOperationResource } from "./argocd-manifest-overrides.ts";
import {
  MEDIA_INGRESS_PRUNE_FLAG,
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
