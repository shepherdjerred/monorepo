import {
  DiscordAccountIdSchema,
  type DiscordAccountId,
} from "@scout-for-lol/data";
import type { supportAdapterClient } from "@shepherdjerred/ops-clients/support/client.ts";
import { prisma } from "#src/database/index.ts";
import { sendDM } from "#src/discord/utils/dm.ts";
import { getFeedbackUrl } from "#src/discord/utils/feedback.ts";
import { deliverSupportReply } from "#src/lib/discord/support-reply.ts";
import { configuredScoutSupportDelivery } from "#src/support/central-support.ts";
import {
  lockScoutSupportSender,
  scoutLegacySupportFrozen,
} from "#src/support/sender-throttle.ts";

type Queue = ReturnType<typeof supportAdapterClient>["scoutNotifications"];
type Notice = NonNullable<Awaited<ReturnType<Queue["check"]["query"]>>>;
type Claim = NonNullable<Awaited<ReturnType<Queue["claim"]["mutate"]>>>;
type Settlement = Parameters<Queue["settle"]["mutate"]>[0];
type RejectionReason = Extract<Notice, { kind: "rejection" }>["reason"];

const rejectionText = {
  "message-too-long":
    "Your message was not saved: please keep each message under 4,000 characters.",
  "invalid-screenshots":
    "Your message was not saved. Send a message, or up to five PNG, JPEG, or WebP screenshots of 10 MiB or less each.",
  "rate-limited":
    "Your message was not saved. Please wait a minute before sending more messages or screenshots.",
  muted:
    "Your message was not saved. You cannot send another support message right now.",
  rejected:
    "Your message was not saved. Check the message and screenshots before sending again.",
} satisfies Record<RejectionReason, string>;

export function scoutNotificationText(
  notice: Exclude<Notice, { kind: "skip" }>,
) {
  if (notice.kind === "rejection") return rejectionText[notice.reason];
  const screenshotNote = notice.pendingScreenshots
    ? " Check screenshot status there and resend if archival fails."
    : "";
  return `Thanks — your message is saved in Scout's private support inbox. This is an automatic receipt, not an AI answer. A person may reply here; replies are always available at ${getFeedbackUrl()}.${screenshotNote} You can send more details in this DM.`;
}

async function sendNotice(
  userId: DiscordAccountId,
  id: string,
  notice: Notice,
): Promise<Settlement["state"]> {
  if (notice.kind === "skip") return "skipped";
  const nonce = Buffer.from(id.replaceAll("-", ""), "hex").toString(
    "base64url",
  );
  const progress = { attempted: false, confirmed: false };
  const result = await sendDM({
    userId,
    message: scoutNotificationText(notice),
    kind: "support_acknowledgement",
    suppressMentions: true,
    delivery: async (recipient, content) => {
      await deliverSupportReply(recipient, content, {
        nonce,
        onAttempt: () => {
          progress.attempted = true;
        },
        onReceipt: () => {
          progress.confirmed = true;
        },
      });
    },
  });
  if (result === "dm_disabled") return "blocked";
  return result === "sent" && progress.attempted && progress.confirmed
    ? "sent"
    : "unknown";
}

async function drainClaim(
  queue: Queue,
  environment: "beta" | "prod",
  claim: Claim,
  signal: AbortSignal,
) {
  const { requesterId, id, attemptId } = claim;
  if (!requesterId.startsWith("discord:"))
    throw new Error("Invalid Scout receipt requester");
  const userId = DiscordAccountIdSchema.parse(
    requesterId.slice("discord:".length),
  );
  const attempt = { environment, id, attemptId };
  await prisma.$transaction(
    async (tx) => {
      await tx.$executeRaw`SET LOCAL lock_timeout = '3s'`;
      await lockScoutSupportSender(tx, userId);
      if (!(await scoutLegacySupportFrozen(tx))) return;
      const notice = await queue.check.query(attempt, { signal });
      if (notice === null || signal.aborted) return;
      const state = await sendNotice(userId, id, notice);
      await queue.settle.mutate({ ...attempt, state }, { signal });
    },
    { maxWait: 3000, timeout: 25_000 },
  );
}

export async function drainConfiguredScoutNotifications(
  cancellation: AbortSignal,
) {
  const delivery = configuredScoutSupportDelivery();
  if (delivery === undefined) return;
  const { adapter, environment } = delivery;
  const queue = adapter.scoutNotifications;
  const signal = AbortSignal.any([cancellation, AbortSignal.timeout(30_000)]);
  for (let index = 0; index < 25 && !signal.aborted; index += 1) {
    const claim = await queue.claim.mutate({ environment }, { signal });
    if (claim === null) return;
    await drainClaim(queue, environment, claim, signal);
  }
}
