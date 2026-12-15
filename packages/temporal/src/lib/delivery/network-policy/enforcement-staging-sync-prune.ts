import { z } from "zod";
import { canonicalJson } from "homelab/scripts/canonical-json.ts";
import {
  ManagedResourcesSchema,
  parseObject,
  type ManagedResource,
} from "homelab/scripts/argocd/argocd-apply-safety.ts";
import { ArgoResourceSchema } from "#lib/delivery/argocd-proof.ts";
import type { RetiredRouteRelease } from "#lib/delivery/retired-route-prune.ts";
import {
  assertRetiredEnforcementStagingPolicy,
  enforcementStagingNamespace,
} from "./enforcement-staging-prune.ts";

type ArgoRead = (path: string) => Promise<unknown>;

const Application = z.object({
  metadata: z.object({ uid: z.string().min(1) }),
  spec: z
    .object({
      source: z.unknown(),
      destination: z.object({ namespace: z.string().min(1) }),
    })
    .loose(),
});

function identity(resource: ManagedResource): string {
  return `${resource.group ?? ""}/${resource.kind}/${resource.namespace ?? ""}/${resource.name}`;
}

async function obsoleteResources(
  app: string,
  read: ArgoRead,
): Promise<ManagedResource[]> {
  return ManagedResourcesSchema.parse(
    await read(`${app}/managed-resources`),
  ).items.filter(
    (resource) =>
      parseObject(resource.liveState, resource, "liveState") !== null &&
      parseObject(resource.targetState, resource, "targetState") === null,
  );
}

/**
 * The obsolete resources, each narrowed to its namespace, when every one is
 * the destination namespace's staging policy; otherwise null.
 */
function onlyStagingPolicies(
  obsolete: readonly ManagedResource[],
  namespace: string,
): (ManagedResource & { namespace: string })[] | null {
  if (obsolete.length === 0) return null;
  const staging: (ManagedResource & { namespace: string })[] = [];
  for (const resource of obsolete) {
    if (enforcementStagingNamespace(resource, namespace) === null) return null;
    staging.push({ ...resource, namespace });
  }
  return staging;
}

async function proveStagingOnlyPrune(
  release: RetiredRouteRelease & { namespace: string },
  expected: readonly ManagedResource[],
  read: ArgoRead,
): Promise<boolean> {
  const app = encodeURIComponent(release.application);
  const before = await read(`${app}?refresh=hard`);
  const frozen = Application.parse(before);
  if (
    frozen.spec.destination.namespace !== release.namespace ||
    canonicalJson(release.source(before)) !== canonicalJson(frozen.spec.source)
  )
    return false;
  // Re-read inside the bracket: the inventory the sync will prune must be
  // exactly the one proven below.
  const obsolete = onlyStagingPolicies(
    await obsoleteResources(app, read),
    release.namespace,
  );
  if (
    obsolete === null ||
    canonicalJson(obsolete.map((resource) => identity(resource)).sort()) !==
      canonicalJson(expected.map((resource) => identity(resource)).sort())
  )
    return false;
  const desired = z
    .object({ manifests: z.array(z.string()) })
    .parse(
      await read(
        `${app}/manifests?revision=${encodeURIComponent(release.revision)}`,
      ),
    )
    .manifests.map((manifest) =>
      ArgoResourceSchema.parse(JSON.parse(manifest)),
    );
  const seen = new Set<string>();
  for (const resource of obsolete) {
    await assertRetiredEnforcementStagingPolicy({
      application: release.application,
      resource,
      desired,
      defaultNamespace: release.namespace,
      read,
      seen,
    });
  }
  const after = await read(app);
  release.source(after);
  const settled = Application.parse(after);
  return (
    settled.metadata.uid === frozen.metadata.uid &&
    canonicalJson(settled.spec) === canonicalJson(frozen.spec)
  );
}

/**
 * Whether the owned sync of any Application may prune when its only
 * obsolete resources are retired `enforcement-staging-<namespace>`
 * NetworkPolicies (#5035) in its destination namespace (AI-855).
 *
 * Fail-closed and non-blocking: it returns true only when every obsolete
 * resource passes `assertRetiredEnforcementStagingPolicy`, the obsolete
 * inventory is the same inside the proof, and the Application's UID and spec
 * are unchanged across it. Any other obsolete resource, a failed read or
 * proof, or a changed Application returns false, so the sync proceeds
 * unpruned exactly as it did before this rule existed.
 */
export async function enforcementStagingSyncPrunes(
  release: RetiredRouteRelease,
  read: ArgoRead,
): Promise<boolean> {
  try {
    const app = encodeURIComponent(release.application);
    // Cached inventory may rule a release out, but can never authorize prune.
    const cached = await obsoleteResources(app, read);
    const candidateNamespace = release.namespace ?? cached[0]?.namespace;
    if (
      candidateNamespace === undefined ||
      candidateNamespace === "" ||
      onlyStagingPolicies(cached, candidateNamespace) === null
    )
      return false;
    const current = await read(`${app}?refresh=hard`);
    const observed = Application.parse(current);
    if (
      canonicalJson(release.source(current)) !==
      canonicalJson(observed.spec.source)
    )
      return false;
    const namespace = release.namespace ?? observed.spec.destination.namespace;
    if (namespace !== observed.spec.destination.namespace) return false;
    const candidates = onlyStagingPolicies(
      await obsoleteResources(app, read),
      namespace,
    );
    return candidates === null
      ? false
      : await proveStagingOnlyPrune(
          { ...release, namespace },
          candidates,
          read,
        );
  } catch {
    // This rule runs for every Application, so an unproven staging policy
    // stays prune-pending rather than refusing a sync that never pruned.
    return false;
  }
}
