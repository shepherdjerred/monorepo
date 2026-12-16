import type {
  Prisma,
  MediaIntent,
  Operation,
} from "#generated/prisma/client.ts";
import type { MovieRestoreReceiptV1 } from "#shared/movie-editions/restore-v1.ts";
import { readMovieChoice } from "#infrastructure/movie-editions/authority.ts";
import {
  lockMovieChoiceIdentities,
  type MovieChoiceAccess,
} from "#infrastructure/movie-editions/access.ts";
import type { MovieManagementInvocation } from "#infrastructure/movie-editions/management/invocation.ts";
import type { MovieChoiceFreshness } from "#infrastructure/movie-editions/freshness.ts";
import { PlexBindingProtection } from "#infrastructure/plex-binding/errors.ts";
import { captureExplicitOwnerMovieRestoreV1 } from "./owner-restore.ts";
import { assertLibraryMovieRestorePolicy } from "./restore-demand.ts";

/** Fresh serving consent is independent of the completed physical restore's original invocation. */
export async function captureMovieRestorePlexDemand(
  tx: Prisma.TransactionClient,
  input: {
    receipt: MovieRestoreReceiptV1;
    operation?: Operation;
    target: MediaIntent;
    access: MovieChoiceAccess;
  },
  invocation: MovieManagementInvocation,
) {
  if (input.operation !== undefined) {
    const owner = await captureExplicitOwnerMovieRestoreV1(
      tx,
      { ...input, operation: input.operation, command: input.receipt.input },
      invocation,
    );
    if (owner !== null) return owner;
  }
  const scope = input.receipt.scope;
  await lockMovieChoiceIdentities(tx, { mediaIds: [scope.mediaId] });
  const requests = await tx.mediaRequest.findMany({
    where: {
      mediaId: scope.mediaId,
      edition: scope.edition,
      active: true,
      direct: true,
      excluded: false,
    },
    orderBy: { id: "asc" },
  });
  if (requests.length === 0)
    return assertLibraryMovieRestorePolicy(
      tx,
      {
        scope,
        assetId: input.receipt.after.id,
        assetProperties: input.receipt.after.properties,
        target: input.target,
        recoveryEpoch: input.receipt.after.ownershipEpoch,
        access: input.access,
        onPolicyMismatch: () => new PlexBindingProtection("ownership_changed"),
        onSectionMismatch: () => new PlexBindingProtection("wrong_section"),
      },
      invocation,
    );
  const guards: MovieChoiceFreshness[] = [];
  for (const request of requests) {
    const choice = await readMovieChoice(tx, {
      requestId: request.id,
      expectedScope: scope,
      access: input.access,
      budget: invocation.budget,
    });
    if (choice.status !== "authorized")
      throw new PlexBindingProtection("scope_changed");
    guards.push(choice.freshness);
  }
  return {
    expiresAtMs: Math.min(...guards.map((guard) => guard.expiresAtMs)),
    assertActive: () => {
      for (const guard of guards) guard.assertActive();
    },
  };
}
