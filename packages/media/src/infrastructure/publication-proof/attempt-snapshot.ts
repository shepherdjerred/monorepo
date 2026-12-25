import type { Prisma } from "#generated/prisma/client.ts";
import { nativeJson } from "#shared/encoding/json.ts";
import { legacyRecoveryEpoch } from "#shared/legacy-markers.ts";

export function nativeAttempt(row: {
  id: string;
  releaseId: string;
  sponsorRequestId: string | null;
  mediaIds: string[];
  generations: Prisma.JsonValue;
  state: string;
  torrentId: string | null;
  operationId: string;
  coordinatorOperationId: string | null;
  failure: Prisma.JsonValue;
  filePlan: Prisma.JsonValue;
}) {
  return nativeJson({
    id: row.id,
    releaseId: row.releaseId,
    sponsorRequestId: row.sponsorRequestId,
    mediaIds: row.mediaIds,
    generations: row.generations,
    state: row.state,
    torrentId: row.torrentId,
    operationId: row.operationId,
    coordinatorOperationId: row.coordinatorOperationId,
    failure: row.failure,
    filePlan: row.filePlan,
    ...legacyRecoveryEpoch,
  });
}
