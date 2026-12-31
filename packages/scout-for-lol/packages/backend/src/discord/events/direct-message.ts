import { ChannelType, type Message } from "discord.js";
import { TRPCError } from "@trpc/server";
import { DiscordAccountIdSchema } from "@scout-for-lol/data";
import { prisma, type ExtendedPrismaClient } from "#src/database/index.ts";
import { sendDM } from "#src/discord/utils/dm.ts";
import { getFeedbackUrl } from "#src/discord/utils/feedback.ts";
import {
  queueCentralDmRejection,
  requireScoutSupportIntake,
  submitScoutSupportMessage,
} from "#src/support/intake.ts";
import { DiscordScreenshotSchema } from "#src/support/screenshots.ts";
import { wakeSupportJobs } from "#src/support/jobs.ts";
import { claimSupportFailureNotice } from "#src/support/sender-throttle.ts";

type SupportMessage = Pick<
  Message,
  | "id"
  | "author"
  | "channel"
  | "channelId"
  | "content"
  | "attachments"
  | "createdAt"
  | "client"
>;
type Sender = ReturnType<typeof DiscordAccountIdSchema.parse>;
type Screenshot = ReturnType<typeof DiscordScreenshotSchema.parse> & {
  id: string;
};

export async function handleSupportDirectMessage(
  message: SupportMessage,
  db: ExtendedPrismaClient = prisma,
): Promise<void> {
  if (message.channel.type !== ChannelType.DM || message.author.bot) return;
  if (message.content.trim().length === 0 && message.attachments.size === 0)
    return;
  const userId = DiscordAccountIdSchema.parse(message.author.id);
  const mode = await requireScoutSupportIntake();
  if (mode === "central") {
    await handleCentralDirectMessage(message, userId, db);
    return;
  }
  const failureNotice = (text: string) =>
    notifyLegacySupportFailure({ message, db, userId, text });
  if (message.content.length > 4000) {
    await failureNotice(
      "Your message was not saved: please keep each message under 4,000 characters.",
    );
    return;
  }
  const { screenshots, rejectedFile } = supportAttachments(message);
  if (message.content.trim().length === 0 && screenshots.length === 0) {
    await failureNotice(
      "Nothing was saved. Send a message, or up to five PNG, JPEG, or WebP screenshots of 10 MiB or less each.",
    );
    return;
  }
  try {
    const saved = await submitDirectMessage(message, userId, screenshots, {
      mode: "legacy",
      db,
    });
    if (saved.mode !== "legacy" || !saved.inserted) return;
  } catch (error) {
    if (error instanceof TRPCError) {
      await failureNotice(`Your message was not saved: ${error.message}`);
      return;
    }
    await failureNotice(
      `I couldn't save your message to Scout's support inbox. Please resend it in a moment, or try ${getFeedbackUrl()}`,
    );
    throw error;
  }
  await wakeSupportJobs();
  if (rejectedFile)
    await failureNotice(
      "Your message and supported screenshots were saved, but some attachments were not. Send up to five PNG, JPEG, or WebP screenshots of 10 MiB or less each.",
    );
}

function submitDirectMessage(
  message: SupportMessage,
  userId: Sender,
  screenshots: Screenshot[],
  options: { mode: "legacy" | "central"; db: ExtendedPrismaClient },
) {
  return submitScoutSupportMessage(
    {
      discordId: userId,
      username: message.author.username,
      body: message.content,
      createdAt: message.createdAt,
      source: "DISCORD_DM",
      discordMessageId: message.id,
      discordChannelId: message.channelId,
      discordAttachments: screenshots,
    },
    options,
  );
}

function centralRejectionReason(error: unknown) {
  if (!(error instanceof TRPCError)) return null;
  if (error.code === "TOO_MANY_REQUESTS") return "rate-limited";
  if (error.code === "FORBIDDEN") return "muted";
  if (error.code === "BAD_REQUEST" || error.code === "CONFLICT")
    return "rejected";
  return null;
}

async function handleCentralDirectMessage(
  message: SupportMessage,
  userId: Sender,
  db: ExtendedPrismaClient,
) {
  const reject = async (
    reason: Parameters<typeof queueCentralDmRejection>[0]["reason"],
  ) => {
    const { queued } = await queueCentralDmRejection(
      {
        reason,
        discordId: userId,
        sourceId: message.id,
      },
      db,
    );
    if (queued) await wakeSupportJobs();
  };
  if (message.content.length > 4000) {
    await reject("message-too-long");
    return;
  }
  const { screenshots, rejectedFile } = supportAttachments(message);
  if (rejectedFile) {
    await reject("invalid-screenshots");
    return;
  }
  try {
    await submitDirectMessage(message, userId, screenshots, {
      mode: "central",
      db,
    });
  } catch (error) {
    const reason = centralRejectionReason(error);
    if (reason === null) throw error;
    await reject(reason);
  }
}

async function notifyLegacySupportFailure({
  message,
  db,
  userId,
  text,
}: {
  message: SupportMessage;
  db: ExtendedPrismaClient;
  userId: Sender;
  text: string;
}) {
  if (!(await claimSupportFailureNotice(db, userId))) return;
  await sendDM({
    client: message.client,
    prisma: db,
    userId,
    kind: "support_acknowledgement",
    message: text,
    suppressMentions: true,
  });
}

function attachmentContentType(attachment: {
  contentType: string | null;
  name: string;
}): string {
  if (attachment.contentType !== null) return attachment.contentType;
  const name = attachment.name.toLowerCase();
  if (name.endsWith(".png")) return "image/png";
  if (name.endsWith(".webp")) return "image/webp";
  return /\.jpe?g$/i.test(name) ? "image/jpeg" : "unsupported";
}

function supportAttachments(message: SupportMessage) {
  const screenshots: Screenshot[] = [];
  let rejectedFile = false;
  for (const attachment of message.attachments.values()) {
    const file = DiscordScreenshotSchema.safeParse({
      name: attachment.name,
      url: attachment.url,
      size: attachment.size,
      contentType: attachmentContentType(attachment),
    });
    if (!file.success || screenshots.length >= 5) rejectedFile = true;
    else screenshots.push({ ...file.data, id: attachment.id });
  }

  return { screenshots, rejectedFile };
}
