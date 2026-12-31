import { stuckSentence } from "#shared/loud-failures/stuck.ts";
import { z } from "zod";
import type { Prisma } from "#generated/prisma/client.ts";
import type { Delivery } from "#automation/notifications/recipient.ts";
import {
  formatSubtitleBatchMessage,
  SubtitleSeasonBatchSchema,
} from "./subtitle-batch-format.ts";

type PersonalTarget = { channel: "email" | "discord"; recipient: string };
type ComposedMessage = PersonalTarget & { subject: string; text: string };

const NewRequestPayloadSchema = z.object({
  requesterName: z.string(),
  mediaTitle: z.string(),
});

const RequestStalledPayloadSchema = z.object({
  mediaId: z.string(),
  reason: z.string(),
  mediaTitle: z.string().optional(),
  /** Nothing was ever found, as opposed to a download that stopped. */
  stuck: z.boolean().default(false),
});

export const SENSIBLE_EVENT_KINDS = new Set([
  // Retired deliveries still take the eligibility path instead of generic send.
  "issue_reported",
  "issue_updated",
  "issue_resolved",
  "new_request",
  "request_stalled",
]);

function composeNewRequest(
  publicOrigin: string,
  delivery: Delivery,
  target: PersonalTarget,
): ComposedMessage | null {
  if (delivery.user.role !== "owner") return null;
  const parsed = NewRequestPayloadSchema.safeParse(delivery.event.payload);
  if (!parsed.success) return null;
  const { mediaId } = delivery.event;
  const path =
    mediaId === null
      ? "/notifications"
      : `/media/${encodeURIComponent(mediaId)}`;
  return {
    ...target,
    subject: `Media: ${parsed.data.requesterName} requested ${parsed.data.mediaTitle.slice(0, 120)}`,
    text: `${parsed.data.requesterName} requested ${parsed.data.mediaTitle}.\n${new URL(path, publicOrigin).toString()}`,
  };
}

async function composeRequestStalled(
  tx: Prisma.TransactionClient,
  publicOrigin: string,
  delivery: Delivery,
  target: PersonalTarget,
): Promise<ComposedMessage | null> {
  const parsed = RequestStalledPayloadSchema.safeParse(delivery.event.payload);
  if (!parsed.success) return null;
  const media = await tx.mediaItem.findUnique({
    where: { id: parsed.data.mediaId },
    select: { title: true },
  });
  const title = parsed.data.mediaTitle ?? media?.title ?? "Media item";
  const path = `/media/${encodeURIComponent(parsed.data.mediaId)}`;
  const url = new URL(path, publicOrigin).toString();
  if (parsed.data.stuck)
    return {
      ...target,
      subject: `Media: ${title.slice(0, 140)} is stuck`,
      text: `${stuckSentence(parsed.data.reason)} Nothing has happened for a day.\n${url}`,
    };
  return {
    ...target,
    subject: `Media: ${title.slice(0, 140)} download stalled`,
    text: `${title} download is stalled (${parsed.data.reason.replaceAll("_", " ")}). Media is searching for another release, or you can pick one manually.\n${url}`,
  };
}

/** Compose email/Discord text for Wave 5.3 sensible notification kinds. */
export async function composeSensibleMessage(
  tx: Prisma.TransactionClient,
  publicOrigin: string,
  delivery: Delivery,
  target: PersonalTarget,
): Promise<ComposedMessage | null> {
  switch (delivery.event.kind) {
    case "new_request": {
      return composeNewRequest(publicOrigin, delivery, target);
    }
    case "request_stalled": {
      return composeRequestStalled(tx, publicOrigin, delivery, target);
    }
    default: {
      return null;
    }
  }
}

/** Format a season-batched `subtitles_ready` email/Discord message if present. */
export function composeSubtitleBatchMessage(input: {
  payload: unknown;
  eligibleMediaIds: ReadonlySet<string>;
  publicOrigin: string;
  target: PersonalTarget;
}): ComposedMessage | null {
  const parsed = z
    .object({ seasonBatch: SubtitleSeasonBatchSchema })
    .safeParse(input.payload);
  if (!parsed.success) return null;
  const episodes = parsed.data.seasonBatch.episodes.filter((episode) =>
    input.eligibleMediaIds.has(episode.mediaId),
  );
  if (episodes.length === 0) return null;
  const formatted = formatSubtitleBatchMessage({
    ...parsed.data.seasonBatch,
    episodes,
  });
  const lines = [formatted.title];
  if (formatted.body !== null) lines.push(formatted.body);
  lines.push(new URL(formatted.href, input.publicOrigin).toString());
  return {
    ...input.target,
    subject: `Media: ${formatted.title.slice(0, 160)}`,
    text: lines.join("\n"),
  };
}
