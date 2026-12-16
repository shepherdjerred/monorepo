import type { CompensationExecutionDiscovery } from "#infrastructure/native-compensation/execution/discovery.ts";
import { nativeJson } from "#infrastructure/native-recovery/snapshots.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import type { CompensationFileContext } from "./execution.ts";
import { runCompensationMeasurementCore } from "./shared/proof-measurement.ts";

/** Discovery supplies comparison DATA only. Every byte read precedes DB/path locks. */
export async function measureCompensationExecution(
  initial: CompensationFileContext,
  discovery: CompensationExecutionDiscovery,
  assertActive: () => void,
) {
  const current = discovery.chain[0];
  if (current === undefined)
    throw new Error("Compensation measurement omitted current entry");
  const scope = current.descriptor.scope;
  const approved = current.descriptor.approvedFileEvidence;
  return await runCompensationMeasurementCore(initial, {
    intent: {
      transitionId: scope.transition.transitionId,
      intentHash: scope.transition.intentHash,
      intent: scope.intent,
    },
    currentId: current.locator.id,
    ancestors: [null, ...discovery.chain.slice(1)].map((ancestor) => ({
      continuationId: ancestor?.locator.id ?? null,
      allowAbsent: ancestor?.execution === null,
    })),
    // A committed execution cannot acquire a replacement namespace during retry.
    verifyExistingNamespace: current.execution !== null,
    approved,
    assertActive,
    verifyAdmission({ allRecords, participants }) {
      if (
        current.execution === null &&
        (allRecords.length !== approved.acknowledgedEffects.length ||
          snapshotHash(nativeJson(participants)) !==
            snapshotHash(nativeJson(approved.participants)))
      )
        throw new FileOperationConflict(
          "Compensation effects lack durable execution identity",
        );
    },
  });
}
