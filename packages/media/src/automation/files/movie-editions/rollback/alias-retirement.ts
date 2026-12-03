import { FileGuardError, type FilePlanEntry } from "#automation/files/types.ts";
import { plannedUpgradeAlias } from "#automation/files/paths/upgrade-overlap.ts";
import {
  physicalKey,
  type PublicationEffectState,
} from "#automation/publication-proof/effect-state.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { PhysicalPathState } from "#shared/publication-proof/effects.ts";

type Present = Extract<PhysicalPathState, { state: "present" }>;
type Absent = Extract<PhysicalPathState, { state: "absent" }>;
type Retirement = {
  entryOperationId: string;
  assetId: string;
  canonical: Present;
  alias: Absent;
};

/** Unlinking the verified alias changes the installed inode's ctime. Keep the
 * immutable forward outcome and use the exact retired state as the inverse's
 * baseline. Every other participant and field still follows the native WAL. */
export function applyMovieRollbackAliasRetirement(
  state: PublicationEffectState,
  entry: FilePlanEntry,
  published: PhysicalPathState | undefined,
  retirements: readonly Retirement[],
): void {
  const [retirement] = retirements;
  const key = physicalKey("movies", {
    root: "library",
    path: entry.libraryPath,
  });
  if (
    entry.upgradeOverlap === undefined ||
    state.next !== undefined ||
    retirements.length !== 1 ||
    retirement?.entryOperationId !== entry.operationId ||
    retirement.assetId !== entry.assetId ||
    published?.state !== "present" ||
    published.root !== "library" ||
    published.path !== entry.libraryPath ||
    published.sha256 !== entry.checksum ||
    published.sizeBytes !== entry.sizeBytes ||
    identityHash(state.physical.get(key) ?? null) !== identityHash(published) ||
    retirement.alias.root !== "library" ||
    retirement.alias.path !== plannedUpgradeAlias(entry) ||
    identityHash(retirement.alias.ancestors) !==
      identityHash(published.identity.ancestors) ||
    identityHash(retirement.canonical) !==
      identityHash({
        ...published,
        identity: {
          ...published.identity,
          ctimeNs: retirement.canonical.identity.ctimeNs,
        },
      })
  )
    throw new FileGuardError("movie_rollback_alias_retirement_changed");
  state.physical.set(key, retirement.canonical);
}
