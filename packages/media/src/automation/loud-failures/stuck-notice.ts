import type { MediaAutomationContext } from "#automation/context.ts";
import {
  currentRecoveryEpoch,
  dispatchToRecipients,
} from "#automation/notifications/dispatch/direct.ts";
import { serializable } from "#automation/store.ts";
import {
  artworkAncestrySelect,
  rootMedia,
} from "#infrastructure/library/views/artwork.ts";
import { readStuckRequests } from "#infrastructure/stuck-requests/read.ts";
import { stuckSentence } from "#shared/loud-failures/stuck.ts";

/**
 * Tells the owner once about each title that has made no progress for a day.
 * Every movie or episode is marked, so a series says so again only when
 * another of its episodes gets stuck, or someone asks for it again.
 */
export async function noticeStuckRequests(
  context: Pick<MediaAutomationContext, "db" | "now">,
): Promise<number> {
  const now = context.now?.() ?? new Date();
  return await serializable(context.db, async (tx) => {
    const stuck = await readStuckRequests(tx, now);
    if (stuck.size === 0) return 0;
    const items = await tx.mediaItem.findMany({
      where: { id: { in: [...stuck.keys()] } },
      select: artworkAncestrySelect,
      orderBy: { id: "asc" },
    });
    const marks = items.map((item) => ({
      key: `request-stuck:${item.id}:${stuck.get(item.id)?.since ?? ""}`,
      rootId: rootMedia(item).id,
      reason: stuck.get(item.id)?.reason ?? "not_started",
    }));
    const known = await tx.applicationEvent.findMany({
      where: { dedupeKey: { in: marks.map((mark) => mark.key) } },
      select: { dedupeKey: true },
    });
    const told = new Set(known.map((event) => event.dedupeKey));
    const fresh = new Map<string, typeof marks>();
    for (const mark of marks) {
      if (told.has(mark.key)) continue;
      fresh.set(mark.rootId, [...(fresh.get(mark.rootId) ?? []), mark]);
    }
    const owners = await tx.mediaUser.findMany({
      where: { role: "owner", restricted: false },
      include: { notificationPreference: true },
    });
    const epoch = await currentRecoveryEpoch(tx);
    for (const [mediaId, titleMarks] of fresh) {
      const root = await tx.mediaItem.findUniqueOrThrow({
        where: { id: mediaId },
        select: { title: true },
      });
      const [event] = await tx.applicationEvent.createManyAndReturn({
        data: titleMarks.map((mark) => ({
          dedupeKey: mark.key,
          mediaId,
          kind: "request_stalled",
          payload: {
            mediaId,
            reason: mark.reason,
            stuck: true,
            mediaTitle: root.title,
            recoveryEpoch: epoch,
          },
        })),
        select: { id: true, payload: true },
      });
      const [first] = titleMarks;
      if (event === undefined || first === undefined)
        throw new Error("Stuck request notice was not recorded");
      await dispatchToRecipients(tx, {
        eventId: event.id,
        kind: "request_stalled",
        epoch,
        recipients: owners,
        now,
        rendered: {
          title: `${root.title} is stuck`,
          body: `${stuckSentence(first.reason)} Nothing has happened for a day.`,
          href: `/media/${encodeURIComponent(mediaId)}`,
        },
      });
    }
    return fresh.size;
  });
}
