import type {
  Prisma,
  MediaIntent,
  MediaKind,
  MediaRequest,
} from "#generated/prisma/client.ts";
import { MediaError } from "#application/errors.ts";
import { needsRestore } from "#infrastructure/locks.ts";
import {
  commandAutomationEpoch,
  runtimeAuthority,
} from "#infrastructure/runtime/authority.ts";

/** Routing only: the existing restore Activities independently validate the
 * exact parent, physical cohort, bytes, ownership epoch and current demand. */
export async function continuedRequestRestore(
  tx: Prisma.TransactionClient,
  input: { request: MediaRequest; target: MediaIntent; kind: MediaKind },
) {
  const { request, target, kind } = input;
  if (kind === "series" || kind === "season") return null;
  if (request.edition !== "default") return null;
  if (!(await needsRestore(tx, request.mediaId))) return null;
  const epoch = await commandAutomationEpoch(tx);
  const { active } = await runtimeAuthority(tx);
  if (!active || target.automationEpoch !== epoch)
    throw new MediaError(
      "runtime_protected",
      "Current ownership must be verified before restoring this request",
      409,
    );
  return {
    kind: "restore_media",
    details: {
      requestId: request.id,
      requestVersion: request.version,
      cursor: null,
    } satisfies Prisma.InputJsonObject,
    epoch,
  };
}
