import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import { PhysicalPathStateSchema } from "#shared/publication-proof/effects.ts";
import {
  UPGRADE_OVERLAP_BATCH_SIZE,
  UpgradeOverlapScopeV1Schema,
  type UpgradeOverlapScopeV1,
} from "./contract.ts";
import { writeEnvelope } from "./store.ts";

const kind = "retire_media_upgrade_alias_v1";
const Retirement = UpgradeOverlapScopeV1Schema.extend({
  schemaVersion: z.literal(1),
  batchIndex: z.int().min(0).max(24),
  entries: z
    .array(
      z.strictObject({
        entryOperationId: z.string().min(1).max(100),
        assetId: z.uuid(),
        canonical: PhysicalPathStateSchema.options[0],
        alias: PhysicalPathStateSchema.options[1],
      }),
    )
    .min(1)
    .max(UPGRADE_OVERLAP_BATCH_SIZE),
});

type Retirement = z.infer<typeof Retirement>;

function key(scope: UpgradeOverlapScopeV1, batchIndex: number) {
  return `${kind}:${scope.attemptId}:${scope.filePlanHash}:${String(batchIndex)}`;
}

export function recordMediaUpgradeAliasRetirementV1(
  tx: Prisma.TransactionClient,
  input: Retirement,
) {
  const value = Retirement.parse(input);
  return writeEnvelope(tx, {
    kind,
    key: key(value, value.batchIndex),
    scope: value,
    value,
  });
}
