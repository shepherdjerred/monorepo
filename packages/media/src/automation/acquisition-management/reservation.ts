import type { Prisma } from "#generated/prisma/client.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { effectiveRequestWhere } from "#infrastructure/request-claims.ts";
import { readLibrarySeriesManagement } from "#infrastructure/acquisition-identity/library-management.ts";

/** A real requester remains distinct from positive household management permission. */
export async function reservationAuthority(
  tx: Prisma.TransactionClient,
  context: MediaAutomationContext,
  input: {
    mediaId: string;
    mediaIds: string[];
    epoch: number;
  },
) {
  const sponsor = await tx.mediaRequest.findFirst({
    where: { mediaId: input.mediaId, ...effectiveRequestWhere },
    orderBy: { createdAt: "asc" },
  });
  if (sponsor !== null) return { kind: "request" as const, sponsor };
  const invocation = context.libraryManagement;
  if (invocation === undefined)
    throw new Error(
      "Library acquisition needs its original configured invocation",
    );
  const management = await readLibrarySeriesManagement(
    tx,
    { mediaIds: input.mediaIds, epoch: input.epoch, access: invocation.access },
    invocation,
  );
  return management === null
    ? null
    : { kind: "library" as const, sponsor: null, ...management };
}
