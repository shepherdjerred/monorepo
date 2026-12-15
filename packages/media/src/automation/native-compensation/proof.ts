import {
  NativeCompensationFileEvidenceSchema,
  NativeCompensationScopeSchema,
  type NativeCompensationScope,
} from "#shared/native-recovery/compensation.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import { assertPublicationActive } from "#automation/publication-proof/invocation.ts";
import { compensationAncestors } from "#infrastructure/native-compensation/records.ts";
import type { CompensationFileContext } from "./execution.ts";
import { captureCompensationProofCore } from "./shared/proof-measurement.ts";

export async function captureCompensationProof(
  initial: CompensationFileContext,
  scope: NativeCompensationScope,
  input: {
    planId: string;
    currentContinuationId?: string;
    budget: PublicationAuthorityReadBudget;
  },
) {
  const { planId, currentContinuationId, budget } = input;
  assertPublicationActive(initial.files);
  const previous =
    scope.previousCompensation === null
      ? []
      : await compensationAncestors(
          initial.files.db,
          scope.previousCompensation.continuationId,
          budget,
        );
  const namespaces = [
    null,
    ...previous.map((item) => item.row.id),
    ...(currentContinuationId === undefined ? [] : [currentContinuationId]),
  ].map((continuationId) => ({
    continuationId,
    allowAbsent: previous.some(
      (item) => item.row.id === continuationId && item.execution === null,
    ),
  }));
  const core = await captureCompensationProofCore(initial, {
    intent: {
      transitionId: scope.transition.transitionId,
      intentHash: scope.transition.intentHash,
      intent: scope.intent,
    },
    planId,
    recoveryEpoch: scope.request.recoveryEpoch,
    namespaces,
    currentContinuationId: currentContinuationId ?? null,
  });
  const evidence = NativeCompensationFileEvidenceSchema.parse({
    schemaVersion: 2,
    ...core.baseEvidence,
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

export async function prepareNativeCompensationProof(
  context: CompensationFileContext,
  planId: string,
  budget: PublicationAuthorityReadBudget,
) {
  const plan = await context.files.db.nativeRecoveryPlan.findUniqueOrThrow({
    where: { id: planId },
  });
  budget.consume(1);
  assertPublicationActive(context.files);
  return await captureCompensationProof(
    context,
    NativeCompensationScopeSchema.parse(plan.scope),
    { planId, budget },
  );
}
