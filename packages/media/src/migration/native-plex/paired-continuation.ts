import { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  PendingLegacyClaimsError,
  reopenLegacyClaimProtection,
} from "#infrastructure/recovery/legacy-claims/protection.ts";
import { identityHash } from "#infrastructure/acquisition-identity/snapshot.ts";
import type { PlexBindingExecution } from "#shared/plex-binding/activities.ts";
import { observeNativePlex, type NativePlexContext } from "./producer.ts";

type ContinuationKey = {
  continuationId: string;
  operationId: string;
  recoveryEpoch: number;
};

type ContinuationRow = {
  recoveryEpoch: number;
  coordinatorOperationId: string | null;
  descriptor: unknown;
  descriptorHash: string;
};

type Transaction = Parameters<
  Parameters<NativePlexContext["db"]["$transaction"]>[0]
>[0];

export async function observePairedContinuation<
  CompletedResult,
  ReadyResult,
  ProtectedResult,
>(options: {
  context: NativePlexContext;
  input: ContinuationKey;
  execution: PlexBindingExecution;
  readCompleted: (
    tx: Transaction,
    budget: PublicationAuthorityReadBudget,
  ) => Promise<CompletedResult | null>;
  findRow: () => Promise<ContinuationRow>;
  descriptorChangedMessage: string;
  parseMediaIds: (rawDescriptor: unknown) => string[];
  readyResult: ReadyResult;
  protectionReason: (error: unknown) => string | null;
  markProtected: () => Promise<unknown>;
  protectedResult: (reason: string) => ProtectedResult;
}): Promise<CompletedResult | ReadyResult | ProtectedResult> {
  const { context, input, execution } = options;
  execution.assertActive();
  const budget = new PublicationAuthorityReadBudget();
  const run = async <T>(work: () => Promise<T>) => {
    execution.assertActive();
    const result = await work();
    execution.assertActive();
    return result;
  };
  let mediaIds: string[] = [];
  try {
    const completed = await run(() =>
      context.db.$transaction((tx) => options.readCompleted(tx, budget)),
    );
    if (completed !== null) return completed;
    const row = await run(options.findRow);
    budget.consume(1);
    if (
      row.recoveryEpoch !== input.recoveryEpoch ||
      row.coordinatorOperationId !== input.operationId ||
      identityHash(row.descriptor) !== row.descriptorHash
    )
      throw new Error(options.descriptorChangedMessage);
    mediaIds = options.parseMediaIds(row.descriptor);
    if (await run(() => reopenLegacyClaimProtection(context.db, mediaIds)))
      throw new PendingLegacyClaimsError(mediaIds);
    await observeNativePlex(
      context,
      { operationId: input.operationId },
      execution,
      budget,
    );
    return options.readyResult;
  } catch (error) {
    execution.assertActive();
    if (error instanceof PendingLegacyClaimsError && mediaIds.length > 0)
      await run(() => reopenLegacyClaimProtection(context.db, mediaIds));
    const reason = options.protectionReason(error);
    if (reason === null) throw error;
    await run(options.markProtected);
    return options.protectedResult(reason);
  }
}
