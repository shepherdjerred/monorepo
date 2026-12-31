import type { PrismaClient } from "#prisma/client.ts";
import {
  mediaSourceEventId,
  type MediaReceiptLookup,
} from "@shepherdjerred/ops-model/support/media.ts";
import { caseId } from "@shepherdjerred/ops-model/support/contract.ts";
import { sourceEventKey } from "./scout-receipts.ts";

export async function mediaReceipt(
  db: PrismaClient,
  { environment, requesterId, requestId }: MediaReceiptLookup,
) {
  const eventId = mediaSourceEventId(requesterId, requestId);
  const receipt = await db.supportSourceEvent.findUnique({
    where: {
      key: sourceEventKey("media", environment, "media", eventId),
      supportCase: {
        is: { product: "media", environment, channel: "media", requesterId },
      },
    },
    select: { caseNumber: true },
  });

  return receipt?.caseNumber == null
    ? null
    : { id: caseId(receipt.caseNumber) };
}
