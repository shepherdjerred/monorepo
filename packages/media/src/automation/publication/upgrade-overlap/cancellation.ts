import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { PublicationAuthorityReadBudget } from "#infrastructure/publication-proof/read-budget.ts";
import {
  UpgradeOverlapScopeV1Schema,
  type UpgradeOverlapScopeV1,
} from "./contract.ts";
import {
  readEnvelope,
  sameUpgradeOverlapScopeV1,
  writeEnvelope,
} from "./store.ts";
import { UpgradeOverlapObsolete } from "./plan.ts";

const kind = "abort_media_upgrade_exposure_v1";
const Cancellation = UpgradeOverlapScopeV1Schema.extend({
  schemaVersion: z.literal(1),
  coordinatorOperationId: z.uuid(),
});

function key(scope: UpgradeOverlapScopeV1, coordinatorOperationId: string) {
  return `${kind}:${scope.attemptId}:${coordinatorOperationId}:${scope.filePlanHash}`;
}

export async function hasMediaUpgradeExposureAbortV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  coordinatorOperationId: string,
  budget: PublicationAuthorityReadBudget,
) {
  const idempotencyKey = key(scope, coordinatorOperationId);
  const row = await tx.operation.findUnique({ where: { idempotencyKey } });
  if (row === null) return false;
  budget.consume(1);
  const record = Cancellation.parse(
    readEnvelope(row, kind, idempotencyKey, scope).value,
  );
  if (
    record.coordinatorOperationId !== coordinatorOperationId ||
    !sameUpgradeOverlapScopeV1(record, scope)
  )
    throw new Error(
      "Upgrade exposure abort belongs to a different coordinator",
    );
  return true;
}

export async function assertMediaUpgradeExposureActiveV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  coordinatorOperationId: string,
  budget: PublicationAuthorityReadBudget,
) {
  if (
    await hasMediaUpgradeExposureAbortV1(
      tx,
      scope,
      coordinatorOperationId,
      budget,
    )
  )
    throw new UpgradeOverlapObsolete("upgrade_exposure_aborted");
}

/** Commit under the same media locks used by the Network proof writer before
 * removing any unverified alias. A replacement coordinator must expose again. */
export function recordMediaUpgradeExposureAbortV1(
  tx: Prisma.TransactionClient,
  scope: UpgradeOverlapScopeV1,
  coordinatorOperationId: string,
) {
  const value = Cancellation.parse({
    schemaVersion: 1,
    ...scope,
    coordinatorOperationId,
  });
  return writeEnvelope(tx, {
    kind,
    key: key(scope, coordinatorOperationId),
    scope,
    value,
  });
}
