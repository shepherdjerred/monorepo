import type { discoverSeriesPackNativeV1 } from "./discovery.ts";
import { nativeJson } from "#infrastructure/native-recovery/snapshots.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import type { CompensationFileContext } from "#automation/native-compensation/execution.ts";
import { runCompensationMeasurementCore } from "#automation/native-compensation/shared/proof-measurement.ts";

/** Discovery supplies comparison DATA only. Every byte read precedes DB/path locks. */
export async function measureSeriesPackNativeExecutionV1(
  initial: CompensationFileContext,
  discovery: Awaited<ReturnType<typeof discoverSeriesPackNativeV1>>,
  assertActive: () => void,
) {
  if (
    discovery.descriptor === null ||
    discovery.admission === null ||
    !("continuationId" in discovery.input)
  )
    throw new Error("Compensation measurement omitted current entry");
  const scope = discovery.descriptor.scope;
  const approved = discovery.descriptor.approvedFileEvidence;
  const admission = discovery.admission;
  return await runCompensationMeasurementCore(initial, {
    intent: {
      transitionId: scope.transition.transitionId,
      intentHash: scope.transition.intentHash,
      intent: scope.publication.intent,
    },
    currentId: discovery.input.continuationId,
    ancestors: [{ continuationId: null }],
    // Apply truthfully admitted the absent future namespace. Initial creation
    // remains exclusive; retries only accept its actual contiguous causal WAL.
    verifyExistingNamespace: false,
    approved,
    assertActive,
    verifyAdmission() {
      if (
        admission.effectPrefixHash !== approved.effectPrefixHash ||
        snapshotHash(nativeJson(admission.participants)) !==
          snapshotHash(nativeJson(approved.participants))
      )
        throw new FileOperationConflict(
          "Native pack effects lack their actual owner-apply admission",
        );
    },
  });
}
