import type { NativeQuarantineObserverContext } from "#migration/native-network/quarantine.ts";
import { observeCompensationPlexForEntries } from "#migration/native-compensation/plex.ts";
import type { SeriesPackNativeCompensationScopeV3 } from "#shared/native-recovery/series-pack/scope.ts";
import type { SeriesPackNativeNetworkEvidenceV3 } from "#shared/native-recovery/series-pack/evidence.ts";

type Context = Pick<
  NativeQuarantineObserverContext,
  "plex" | "expectedServerMachineId" | "permittedSections"
>;

/**
 * C or D may occupy a canonical path; inventory proves identity, never which bytes are present.
 * Uses each entry's exact original stored path (never a rewritten /data alias); the reviewed
 * Files proof must independently bind workerFilePath to this entry's physical destination.
 */
export function observeSeriesPackNativeCompensationPlexV1(
  context: Context,
  scope: SeriesPackNativeCompensationScopeV3,
  signal: AbortSignal,
): Promise<SeriesPackNativeNetworkEvidenceV3["plex"]> {
  return observeCompensationPlexForEntries({
    context,
    scope,
    entries: scope.publication.intent.entries,
    requireCanonicalRootPath: false,
    signal,
  });
}
