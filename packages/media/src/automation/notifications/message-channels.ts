import { z } from "zod";
import { defaultIntent } from "#shared/editions/scope.ts";
import type { Prisma } from "#generated/prisma/client.ts";
import type { CredentialCipher } from "#application/security.ts";
import type { MediaAutomationContext } from "#automation/context.ts";
import { ItemSchema, publishedItemCurrent } from "./readiness.ts";
import type { Delivery } from "./recipient.ts";

type ChannelMessage = {
  channel: "email" | "discord" | "discord_shared";
  recipient: string;
  subject: string;
  text: string;
};

export const BatchSchema = z.object({
  items: z.array(ItemSchema).max(1000),
  ownerOnly: z.boolean(),
  recoveryEpoch: z.number().int(),
  operationId: z.string().optional(),
});

export async function loadCurrentDeliveryMedia(
  tx: Prisma.TransactionClient,
  item: { mediaId: string; generation: number },
  recoveryEpoch: number,
) {
  const media = await tx.mediaItem.findUniqueOrThrow({
    where: { id: item.mediaId },
    include: { intents: { where: { edition: "default" } } },
  });
  const intent = defaultIntent(media.intents);
  return intent?.generation === item.generation &&
    intent.automationEpoch === recoveryEpoch
    ? media
    : null;
}

export async function itemCurrent(
  tx: Prisma.TransactionClient,
  kind: string,
  item: z.infer<typeof ItemSchema> & { subtitleLanguages?: readonly string[] },
  epoch: number,
): Promise<boolean> {
  if (["media_available", "media_upgraded", "subtitles_ready"].includes(kind)) {
    return publishedItemCurrent(tx, kind, item, epoch);
  }
  if (kind === "files_quarantined" || kind === "files_purged") {
    const decision = await tx.retentionDecision.findUnique({
      where: { id: item.decisionId ?? "" },
    });
    return (
      decision?.edition === "default" &&
      decision.state === (kind === "files_purged" ? "purged" : "quarantined")
    );
  }
  return true;
}

async function sharedTargetChannel(
  context: Pick<MediaAutomationContext, "sharedAnnouncements">,
  delivery: Delivery,
): Promise<{
  channelId: string;
  batch: z.infer<typeof BatchSchema> & { channelId: string };
} | null> {
  if (
    !["media_available", "media_upgraded"].includes(delivery.event.kind) ||
    delivery.user.role !== "owner"
  )
    return null;
  const settings = await context.sharedAnnouncements?.();
  if (
    settings?.enabled !== true ||
    !settings.available ||
    settings.channelId === "" ||
    (delivery.event.kind === "media_upgraded" && !settings.upgrades)
  )
    return null;
  const batch = BatchSchema.extend({ channelId: z.string() }).parse(
    delivery.event.payload,
  );
  if (
    batch.channelId !== settings.channelId ||
    batch.recoveryEpoch !== delivery.recoveryEpoch
  )
    return null;
  return { channelId: settings.channelId, batch };
}

export async function sharedMessage(
  tx: Prisma.TransactionClient,
  context: Pick<MediaAutomationContext, "sharedAnnouncements">,
  delivery: Delivery,
): Promise<ChannelMessage | null> {
  const target = await sharedTargetChannel(context, delivery);
  if (target === null) return null;
  const titles: string[] = [];
  for (const item of target.batch.items) {
    const media = await loadCurrentDeliveryMedia(
      tx,
      item,
      delivery.recoveryEpoch,
    );
    if (
      media !== null &&
      (await itemCurrent(tx, delivery.event.kind, item, delivery.recoveryEpoch))
    )
      titles.push(media.title);
  }
  if (titles.length === 0) return null;
  return {
    channel: "discord_shared",
    recipient: target.channelId,
    subject:
      delivery.event.kind === "media_upgraded"
        ? "Plex library upgrades"
        : "New in Plex",
    text: `${String(titles.length)} title(s):\n${titles
      .slice(0, 10)
      .map((title) => title.slice(0, 100))
      .join("\n")}`,
  };
}

export async function verificationMessage(
  tx: Prisma.TransactionClient,
  context: { cipher: CredentialCipher; publicOrigin: string },
  delivery: Delivery,
): Promise<ChannelMessage | null> {
  if (delivery.channel !== "email")
    throw new Error("Invalid verification channel");
  const { verificationId } = z
    .object({ verificationId: z.string() })
    .parse(delivery.event.payload);
  const record = await tx.emailVerification.findUnique({
    where: { id: verificationId },
  });
  if (record?.userId !== delivery.userId || record.expiresAt <= new Date())
    return null;
  const url = new URL("/notifications/email", context.publicOrigin);
  url.hash = new URLSearchParams({
    verify: context.cipher.decrypt(record.encryptedToken, `email:${record.id}`),
  }).toString();
  return {
    channel: "email",
    recipient: record.email,
    subject: "Verify your Media email",
    text: `Verify this address while signed in to Media: ${url.toString()}`,
  };
}
