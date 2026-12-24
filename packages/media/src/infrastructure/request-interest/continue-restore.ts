import type {
  Prisma,
  MediaKind,
  MediaRequest,
} from "#generated/prisma/client.ts";
import { needsRestore } from "#infrastructure/locks.ts";

/** Routing only: the existing restore Activities independently validate the
 * exact parent, physical cohort, bytes, ownership and current demand. */
export async function continuedRequestRestore(
  tx: Prisma.TransactionClient,
  input: { request: MediaRequest; kind: MediaKind },
) {
  const { request, kind } = input;
  if (kind === "series" || kind === "season") return null;
  if (request.edition !== "default") return null;
  if (!(await needsRestore(tx, request.mediaId))) return null;
  return {
    kind: "restore_media",
    details: {
      requestId: request.id,
      requestVersion: request.version,
      cursor: null,
    } satisfies Prisma.InputJsonObject,
  };
}
