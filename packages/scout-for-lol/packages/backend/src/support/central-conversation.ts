import type { DiscordAccountId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import { z } from "zod";
import {
  ConversationCursorSchema,
  SupportMessageViewSchema,
} from "#src/support/conversations.ts";
import {
  readyScoutWebAdapter,
  withFrozenScoutSupportSender,
} from "#src/support/central-support.ts";

const conversationStates = {
  "needs-reply": "OPEN",
  investigating: "OPEN",
  "waiting-on-customer": "WAITING_ON_USER",
  resolved: "RESOLVED",
} as const;

const CentralMessageViewSchema = SupportMessageViewSchema.extend({
  id: z.uuid(),
});
const DraftViewSchema = SupportMessageViewSchema.shape.screenshots.element.pick(
  {
    id: true,
    name: true,
    size: true,
    status: true,
  },
);
const NotFoundSchema = z.object({
  data: z.object({ code: z.literal("NOT_FOUND") }),
});
export const ScoutPortalCursorSchema = ConversationCursorSchema.extend({
  supportCaseId: z
    .string()
    .regex(/^SUP-[1-9]\d{0,9}$/u)
    .optional(),
});

type Adapter = Awaited<ReturnType<typeof readyScoutWebAdapter>>;

function unavailable() {
  return new TRPCError({
    code: "SERVICE_UNAVAILABLE",
    message: "Scout Support is temporarily unavailable. Please try again.",
  });
}

export function staleConversation() {
  return new TRPCError({
    code: "CONFLICT",
    message: "Your support conversation has changed. Refresh to continue.",
  });
}

async function withCentralConversation<T>(
  operate: (adapter: Adapter) => Promise<T>,
) {
  try {
    return await operate(await readyScoutWebAdapter(unavailable));
  } catch (error) {
    if (error instanceof TRPCError || error instanceof z.ZodError) throw error;
    if (NotFoundSchema.safeParse(error).success)
      throw new TRPCError({ code: "NOT_FOUND", message: "Message not found." });
    throw unavailable();
  }
}

export function centralUnread(discordId: DiscordAccountId) {
  return withCentralConversation((adapter) =>
    adapter.requester(discordId).unread(),
  );
}

export async function readCentralConversation(
  discordId: DiscordAccountId,
  cursor?: z.output<typeof ScoutPortalCursorSchema>,
) {
  if (cursor !== undefined && cursor.supportCaseId === undefined)
    throw staleConversation();
  return withCentralConversation(async (adapter) => {
    const requester = adapter.requester(discordId);
    const { client, owner } = adapter.attachments(discordId);
    const [history, files] = await Promise.all([
      requester.conversation(cursor?.id),
      cursor === undefined ? client.drafts.query(owner) : [],
    ]);
    if (cursor !== undefined && cursor.supportCaseId !== history.id)
      throw staleConversation();
    const messages = z.array(CentralMessageViewSchema).parse(
      history.messages.map((row) => ({
        id: row.id,
        body: row.body,
        source: row.source,
        context: row.context,
        direction: row.kind === "inbound" ? "INBOUND" : "OUTBOUND",
        createdAt: new Date(row.createdAt),
        screenshots: row.attachments,
        replies:
          row.deliveryStatus === null
            ? []
            : [{ id: row.id, status: row.deliveryStatus }],
      })),
    );
    const oldest = messages.at(-1);
    return {
      conversation:
        history.id === null
          ? null
          : {
              id: history.id,
              status: conversationStates[history.state],
              muted: history.muted,
              userReadAt:
                history.userReadAt === null
                  ? null
                  : new Date(history.userReadAt),
            },
      muted: history.muted,
      drafts: z.array(DraftViewSchema).parse(
        files.map(({ state, ...file }) => ({
          ...file,
          status: state,
        })),
      ),
      messages: messages.reverse(),
      nextCursor:
        oldest === undefined ||
        history.id === null ||
        history.nextBefore === null
          ? null
          : {
              createdAt: oldest.createdAt,
              id: history.nextBefore,
              supportCaseId: history.id,
            },
    };
  });
}

export function markCentralConversationRead(
  discordId: DiscordAccountId,
  messageId: string,
) {
  return withCentralConversation((adapter) =>
    withFrozenScoutSupportSender(
      discordId,
      () => adapter.requester(discordId).markRead(messageId),
      unavailable,
    ),
  );
}

export function deleteCentralConversation(discordId: DiscordAccountId) {
  return withCentralConversation((adapter) =>
    withFrozenScoutSupportSender(
      discordId,
      () => adapter.requester(discordId).erase(),
      unavailable,
    ),
  );
}
