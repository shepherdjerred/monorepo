import { isFinanceRelevantEmail } from "@shepherdjerred/mailbox/finance/relevance.ts";
import type {
  MailboxEventRecord,
  MailboxStore,
} from "@shepherdjerred/mailbox/sync/store-types.ts";

/**
 * Finance accepts ingest requests up to 1 MiB and receives one page per
 * request, so a page ends before it grows past this many JSON bytes.
 */
export const MAX_EVENTS_PAGE_BYTES = 768 * 1024;

/**
 * Leaves out mail that the sender's own domain disowns. A message without a
 * result still counts: some real senders publish no policy.
 */
function isFinanceRelevant(
  message: Awaited<ReturnType<MailboxStore["getMessage"]>>,
  event: MailboxEventRecord,
): boolean {
  const isForged = /\bdmarc\s*=\s*fail\b/iu.test(
    message?.authenticationResults ?? "",
  );
  return (
    !isForged &&
    isFinanceRelevantEmail({
      sender: message?.fromAddress ?? "",
      subject: message?.subject ?? "",
      listUnsubscribe: message?.listUnsubscribe,
      folderPath: message?.folderPath ?? event.toFolderPath,
    })
  );
}

async function toJsonEvent(store: MailboxStore, event: MailboxEventRecord) {
  const message = await store.getMessage(event.messageId);
  const subject = message?.subject ?? "";
  const sender = message?.fromAddress ?? "";
  const rawBody = message?.rawBody ?? null;
  return {
    eventSeq: Number(event.eventSeq),
    messageId: event.messageId,
    subject,
    sender,
    receivedAt: (message?.receivedAt ?? event.createdAt).toISOString(),
    excerptText: message?.excerptText ?? "",
    ...(rawBody === null ? {} : { rawBody }),
    financeRelevant: isFinanceRelevant(message, event),
  };
}

/** Reads up to `limit` events after `sinceSeq`, fewer when they are large. */
export async function buildEventsPage(
  store: MailboxStore,
  sinceSeq: number,
  limit: number,
) {
  const rawEvents = await store.listEventsSince(BigInt(sinceSeq), limit + 1);
  const events: Awaited<ReturnType<typeof toJsonEvent>>[] = [];
  let pageBytes = 0;
  for (const rawEvent of rawEvents.slice(0, limit)) {
    const event = await toJsonEvent(store, rawEvent);
    pageBytes += Buffer.byteLength(JSON.stringify(event));
    // The first event always goes out, so the cursor can advance.
    if (events.length > 0 && pageBytes > MAX_EVENTS_PAGE_BYTES) break;
    events.push(event);
  }
  return {
    previousCursor: sinceSeq,
    nextCursor: events.at(-1)?.eventSeq ?? sinceSeq,
    hasMore: events.length < rawEvents.length,
    events,
  };
}
