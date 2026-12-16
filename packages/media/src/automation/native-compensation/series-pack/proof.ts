import { SeriesPackNativeFileEvidenceV3Schema } from "#shared/native-recovery/series-pack/evidence.ts";
import type { SeriesPackNativeCompensationScopeV3 } from "#shared/native-recovery/series-pack/scope.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { publicationRecordNamespace } from "#filesystem/publication-proof/records.ts";
import { ContentProof } from "#filesystem/content-proof.ts";
import { safePath } from "#filesystem/operations-io.ts";
import { nativeJson } from "#infrastructure/native-recovery/snapshots.ts";
import { canonicalJson } from "#migration/profile-import.ts";
import { assertPublicationActive } from "#automation/publication-proof/invocation.ts";
import type { CompensationFileContext } from "#automation/native-compensation/execution.ts";
import { captureCompensationProofCore } from "#automation/native-compensation/shared/proof-measurement.ts";

export async function captureSeriesPackNativeProofV1(
  initial: CompensationFileContext,
  scope: SeriesPackNativeCompensationScopeV3,
  input: {
    planId: string;
    currentContinuationId?: string;
    budget: PublicationAuthorityReadBudget;
  },
) {
  const { planId, currentContinuationId } = input;
  if (currentContinuationId !== undefined)
    throw new Error(
      "Execution uses the measured namespace path; review cannot adopt a live inverse namespace",
    );
  assertPublicationActive(initial.files);
  if (scope.previousCompensation !== null)
    throw new Error(
      "A previous new-protocol compensation requires its actual ancestry reader",
    );
  const inverseRelative = publicationRecordNamespace({
    transitionId: scope.transition.transitionId,
    continuationId: planId,
  });
  const inverseFilename = await safePath(
    initial.files.roots.tv.control,
    inverseRelative,
    false,
  );
  const absentInverse = new ContentProof();
  await absentInverse.capture(inverseFilename, () =>
    initial.files.checkpoint("compensation-record-proof"),
  );
  absentInverse.seal();
  const inverseAbsence = await absentInverse.reviewAbsence(inverseFilename);
  const core = await captureCompensationProofCore(initial, {
    intent: {
      transitionId: scope.transition.transitionId,
      intentHash: scope.transition.intentHash,
      intent: scope.publication.intent,
    },
    planId,
    recoveryEpoch: scope.request.recoveryEpoch,
    namespaces: [{ continuationId: null, allowAbsent: false }],
    currentContinuationId: null,
    extraContentRefs: [
      // The final lock scope includes this absent namespace. Its same-instance
      // content proof must capture it too; the independent absence proof above
      // continues to bind the reviewed future namespace and its real ancestors.
      { libraryKind: "tv", root: "control", path: inverseRelative },
    ],
    extraAssertCurrent: async () => {
      await absentInverse.reviewAbsence(inverseFilename);
    },
  });
  const evidence = SeriesPackNativeFileEvidenceV3Schema.parse({
    schemaVersion: 3,
    protocol: "series_pack_publication_v3",
    inverseNamespace: {
      root: "control",
      path: inverseRelative,
      state: "absent",
      ancestors: inverseAbsence.ancestors,
    },
    ...core.baseEvidence,
    acknowledgedRaw: core.allRecords.map((record) => JSON.stringify(record)),
    effectPrefixRaw: canonicalJson(
      core.allRecords.map((record) => nativeJson(record)),
    ),
  });
  return {
    context: core.context,
    scope,
    intent: core.intent,
    state: core.state,
    observations: core.observations,
    journals: core.journals,
    evidence,
    assertCurrent: core.assertCurrent,
  };
}
