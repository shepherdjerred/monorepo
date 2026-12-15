import type { FilePlanEntry } from "#automation/files/types.ts";
import {
  prepareContentProof,
  type ContentReference,
} from "#automation/files/content-proof.ts";
import { nativeJson } from "#infrastructure/native-recovery/snapshots.ts";
import { snapshotHash } from "#migration/profile-import.ts";
import { FileOperationConflict } from "#filesystem/operations-types.ts";
import type { MeasurementAuthority } from "#filesystem/content-measurement.ts";
import {
  measurePublicationNamespace,
  type PublicationNamespaceMeasurement,
} from "#filesystem/publication-measurement.ts";
import {
  inspectPublicationRecords,
  publicationRecordNamespace,
} from "#filesystem/publication-proof/records.ts";
import { safePath } from "#filesystem/operations-io.ts";
import {
  publicationReferences,
  observePublicationParticipants,
} from "#automation/publication-proof/participants.ts";
import { replayPublication } from "#automation/publication-proof/replay.ts";
import {
  physicalKey,
  effectHash,
  type PublicationEffectState,
} from "#automation/publication-proof/effect-state.ts";
import { capturePublicationJournalSet } from "#automation/publication-proof/journal-set.ts";
import {
  recordedSubtitleDependencies,
  assertRecordedSubtitleDependencies,
} from "#automation/publication-proof/subtitle-lineage.ts";
import { assertPublicationActive } from "#automation/publication-proof/invocation.ts";
import type { PublicationParticipant } from "#shared/publication-proof/intent.ts";
import type { PublicationIOIntentRef } from "#shared/publication-proof/io.ts";
import type { PublicationEffect } from "#shared/publication-proof/effects.ts";
import { measureCompensationContent } from "#automation/native-compensation/measurement-content.ts";
import type { CompensationFileContext } from "#automation/native-compensation/execution.ts";

export type CompensationRecordObservation = Awaited<
  ReturnType<typeof inspectPublicationRecords>
> & {
  continuationId: string | null;
  kind: "movies" | "tv";
};

export type CompensationNamespaceSpec = {
  continuationId: string | null;
  allowAbsent?: boolean;
};

export function assertCompensationParticipants(
  participants: readonly PublicationParticipant[],
  state: PublicationEffectState,
) {
  for (const participant of participants) {
    const expected = state.physical.get(
      physicalKey(participant.libraryKind, participant.physical),
    );
    if (
      expected === undefined ||
      snapshotHash(nativeJson(expected)) !==
        snapshotHash(nativeJson(participant.physical))
    )
      throw new FileOperationConflict(
        "Compensation path differs from its durable effect prefix",
      );
  }
}

export function compensationRecordBounds(plan: readonly FilePlanEntry[]) {
  const maxRecords = plan.reduce(
    (sum, entry) => sum + 12 + entry.previousSidecars.length * 8,
    0,
  );
  const maxRecordBytes =
    Buffer.byteLength(JSON.stringify(publicationReferences(plan))) * 64 +
    262_144;
  return { maxRecords, maxRecordBytes };
}

function libraryKindsForPlan(plan: readonly FilePlanEntry[]) {
  return [...new Set(plan.map((entry) => entry.libraryKind))].sort();
}

function verifyAndSortCompensationRecords(
  entries: readonly { record: PublicationEffect; hash: string }[],
) {
  const records = [...entries].sort(
    (a, b) => a.record.ordinal - b.record.ordinal,
  );
  if (records.some((item) => effectHash(item.record) !== item.hash))
    throw new FileOperationConflict("Compensation record raw hash changed");
  return records;
}

async function assertObservationsAndJournals(
  observations: readonly CompensationRecordObservation[],
  journals: Awaited<ReturnType<typeof capturePublicationJournalSet>>,
  state: PublicationEffectState,
  onStep?: () => void,
) {
  for (const observation of observations) {
    await observation.assertUnchanged();
    onStep?.();
  }
  for (const journal of journals) {
    await journal.assertCurrent(state);
    onStep?.();
  }
}

async function inspectNamespacesForKind(
  initial: CompensationFileContext,
  input: {
    kind: "movies" | "tv";
    transitionId: string;
    namespaces: readonly CompensationNamespaceSpec[];
    maxRecords: number;
    maxRecordBytes: number;
    checkpoint: () => Promise<void>;
    assertActive?: () => void;
  },
): Promise<CompensationRecordObservation[]> {
  const result: CompensationRecordObservation[] = [];
  for (const ns of input.namespaces) {
    input.assertActive?.();
    result.push({
      kind: input.kind,
      continuationId: ns.continuationId,
      ...(await inspectPublicationRecords(initial.files.roots[input.kind], {
        transitionId: input.transitionId,
        continuationId: ns.continuationId,
        maxRecords: input.maxRecords,
        maxRecordBytes: input.maxRecordBytes,
        checkpoint: input.checkpoint,
        ...(ns.allowAbsent === undefined
          ? {}
          : { allowAbsent: ns.allowAbsent }),
      })),
    });
    input.assertActive?.();
  }
  return result;
}

async function measureNamespacesByKind(
  initial: CompensationFileContext,
  input: {
    plan: readonly FilePlanEntry[];
    transitionId: string;
    currentId: string;
    ancestors: readonly CompensationNamespaceSpec[];
    verifyExistingNamespace: boolean;
    maxRecords: number;
    maxRecordBytes: number;
    checkpoint: () => Promise<void>;
    assertActive: () => void;
  },
) {
  const observations: CompensationRecordObservation[] = [];
  const measurements: {
    kind: "movies" | "tv";
    measurement: PublicationNamespaceMeasurement;
  }[] = [];
  for (const kind of libraryKindsForPlan(input.plan)) {
    observations.push(
      ...(await inspectNamespacesForKind(initial, {
        kind,
        transitionId: input.transitionId,
        namespaces: input.ancestors,
        maxRecords: input.maxRecords,
        maxRecordBytes: input.maxRecordBytes,
        checkpoint: input.checkpoint,
        assertActive: input.assertActive,
      })),
    );
    const binding = {
      transitionId: input.transitionId,
      continuationId: input.currentId,
    };
    if (input.verifyExistingNamespace) {
      await safePath(
        initial.files.roots[kind].control,
        `${publicationRecordNamespace(binding)}/record`,
        false,
      );
      input.assertActive();
    }
    const measurement = await measurePublicationNamespace(
      initial.files.roots[kind],
      {
        ...binding,
        maxRecords: input.maxRecords,
        maxRecordBytes: input.maxRecordBytes,
        assertActive: input.assertActive,
        checkpoint: input.checkpoint,
        ...(initial.files.verifyPlexExclusion === undefined
          ? {}
          : { verifyPlexExclusion: initial.files.verifyPlexExclusion }),
      },
    );
    measurements.push({ kind, measurement });
    input.assertActive();
  }
  return { observations, measurements };
}

export async function runCompensationMeasurementCore(
  initial: CompensationFileContext,
  input: {
    intent: PublicationIOIntentRef;
    currentId: string;
    ancestors: readonly CompensationNamespaceSpec[];
    verifyExistingNamespace: boolean;
    approved: {
      acknowledgedEffects: readonly unknown[];
      effectPrefixHash: string;
    };
    assertActive: () => void;
    verifyAdmission: (ctx: {
      allRecords: readonly PublicationEffect[];
      participants: readonly PublicationParticipant[];
    }) => void;
  },
) {
  const { intent, currentId, approved, assertActive } = input;
  const plan = intent.intent.entries.map((item) => item.entry);
  const dependencies = recordedSubtitleDependencies(intent.intent);
  const { maxRecords, maxRecordBytes } = compensationRecordBounds(plan);
  if (maxRecords < 1 || maxRecords > 10_000 || maxRecordBytes > 16_777_216)
    throw new FileOperationConflict(
      "Compensation record measurement is not bounded",
    );
  const content = await measureCompensationContent(
    initial,
    [...publicationReferences(plan), ...dependencies.references],
    assertActive,
  );
  await initial.files.checkpoint("content-proof-ready");
  assertActive();
  const checkpoint = async () => {
    assertActive();
    await initial.files.checkpoint("compensation-record-proof");
    assertActive();
  };
  const { observations, measurements } = await measureNamespacesByKind(
    initial,
    {
      plan,
      transitionId: intent.transitionId,
      currentId,
      ancestors: input.ancestors,
      verifyExistingNamespace: input.verifyExistingNamespace,
      maxRecords,
      maxRecordBytes,
      checkpoint,
      assertActive,
    },
  );
  const records = verifyAndSortCompensationRecords([
    ...observations.flatMap((item) => item.records),
    ...measurements.flatMap((item) => item.measurement.records),
  ]);
  const allRecords = records.map((item) => item.record);
  const { state } = replayPublication(initial.files, intent, allRecords, {
    continuationId: currentId,
  });
  const journals = await capturePublicationJournalSet(initial.files, state);
  assertActive();
  const participants = await content.participants(plan);
  assertCompensationParticipants(participants, state);
  if (
    snapshotHash(
      nativeJson(allRecords.slice(0, approved.acknowledgedEffects.length)),
    ) !== approved.effectPrefixHash ||
    allRecords
      .slice(approved.acknowledgedEffects.length)
      .some((record) => record.continuationId !== currentId)
  )
    throw new FileOperationConflict(
      "Compensation prefix no longer extends the exact owner review",
    );
  input.verifyAdmission({ allRecords, participants });
  const assertRecords = () =>
    assertObservationsAndJournals(observations, journals, state, assertActive);
  await assertRecords();
  return Object.freeze({
    kind: "measurement" as const,
    intent,
    plan,
    state,
    measurements,
    observations,
    journals,
    allRecords,
    async seal(authority: MeasurementAuthority) {
      const currentActive = authority.assertActive;
      assertActive();
      await authority.assertCurrent();
      authority.assertActive();
      for (const { measurement } of measurements) {
        await measurement.assertUnchanged();
        authority.assertActive();
      }
      await assertRecords();
      const contentProof = await content.seal(authority);
      const context: CompensationFileContext = {
        ...initial,
        files: {
          ...initial.files,
          contentProof,
          publicationDependencies: dependencies,
        },
      };
      const assertCurrent = async () => {
        assertActive();
        currentActive();
        await assertRecordedSubtitleDependencies(
          context.files,
          contentProof,
          intent.intent,
        );
        for (const entry of plan) {
          assertCompensationParticipants(
            await observePublicationParticipants(context.files, entry),
            state,
          );
          currentActive();
        }
        await assertRecords();
        currentActive();
      };
      await assertCurrent();
      return { context, assertCurrent };
    },
  });
}

export async function captureCompensationProofCore(
  initial: CompensationFileContext,
  input: {
    intent: PublicationIOIntentRef;
    planId: string;
    recoveryEpoch: number;
    namespaces: readonly CompensationNamespaceSpec[];
    currentContinuationId: string | null;
    extraContentRefs?: readonly ContentReference[];
    extraAssertCurrent?: () => Promise<void>;
  },
) {
  const { intent, planId, recoveryEpoch, namespaces, currentContinuationId } =
    input;
  const plan = intent.intent.entries.map((item) => item.entry);
  const { maxRecords, maxRecordBytes } = compensationRecordBounds(plan);
  const checkpoint = () =>
    initial.files.checkpoint("compensation-record-proof");
  const observations: CompensationRecordObservation[] = [];
  for (const kind of libraryKindsForPlan(plan))
    observations.push(
      ...(await inspectNamespacesForKind(initial, {
        kind,
        transitionId: intent.transitionId,
        namespaces,
        maxRecords,
        maxRecordBytes,
        checkpoint,
      })),
    );
  const records = verifyAndSortCompensationRecords(
    observations.flatMap((item) => item.records),
  );
  const allRecords = records.map((item) => item.record);
  const { state, actions } = replayPublication(
    initial.files,
    intent,
    allRecords,
    { continuationId: currentContinuationId },
  );
  const journals = await capturePublicationJournalSet(initial.files, state);
  const dependencies = recordedSubtitleDependencies(intent.intent);
  const prepared = await prepareContentProof(initial.files, [
    ...publicationReferences(plan),
    ...dependencies.references,
    ...(input.extraContentRefs ?? []),
  ]);
  const context: CompensationFileContext = {
    ...initial,
    files: {
      ...prepared,
      execution: initial.files.execution,
      publicationDependencies: dependencies,
    },
  };
  const participants: PublicationParticipant[] = [];
  for (const entry of plan)
    participants.push(
      ...(await observePublicationParticipants(context.files, entry)),
    );
  const assertCurrent = async () => {
    assertPublicationActive(context.files);
    if (context.files.contentProof === undefined)
      throw new Error("Compensation content proof missing");
    await assertRecordedSubtitleDependencies(
      context.files,
      context.files.contentProof,
      intent.intent,
    );
    for (const entry of plan)
      assertCompensationParticipants(
        await observePublicationParticipants(context.files, entry),
        state,
      );
    await assertObservationsAndJournals(observations, journals, state);
    if (input.extraAssertCurrent !== undefined)
      await input.extraAssertCurrent();
    assertPublicationActive(context.files);
  };
  await assertCurrent();
  const baseEvidence = {
    lifecycleKind: "publication_compensation" as const,
    planId,
    recoveryEpoch,
    workerPodUid: context.workerPodUid,
    capturedAt: new Date().toISOString(),
    transitionId: intent.transitionId,
    intentHash: intent.intentHash,
    acknowledgedEffects: allRecords,
    effectPrefixHash: snapshotHash(nativeJson(allRecords)),
    participants,
    steps: actions.map((action) => action.descriptor),
    journalDigests: journals.map((item) => ({
      libraryKind: item.kind,
      digest: item.digest,
    })),
  };
  return {
    context,
    intent,
    state,
    observations,
    journals,
    allRecords,
    baseEvidence,
    assertCurrent,
  };
}
