import { withBoundedTemporalClient } from "#client";
import {
  bindAgentChat,
  getAgentChat,
  listAgentChats,
  resolveAgentChatBinding,
} from "#lib/agent-chat-client.ts";
import {
  ImessageCommandSchema,
  PreparedImessageCommandSchema,
  type ImessageCommand,
} from "#shared/agent/agent-chat-imessage.ts";
import {
  agentChatTitleFromPrompt,
  validateAgentChatIngressTimestamp,
} from "#shared/agent/agent-chat-ingress.ts";

/** Strictly below `preparePhotonCommand`'s 1-minute `startToCloseTimeout`. */
const IMESSAGE_CHAT_TEMPORAL_DEADLINE_MS = 45_000;

export const IMESSAGE_HELP =
  "Use /new claude <prompt> or /new codex <prompt>; /chats lists recent chats; /use <chat-id> selects any previous chat; /continue <chat-id> <prompt> continues it directly. Ordinary text continues the selected chat. Text prompts must be 1–4000 characters.";

function makeMessage(content: string) {
  return PreparedImessageCommandSchema.parse({ kind: "message", content });
}

export async function prepareImessageChatCommand(
  rawCommand: ImessageCommand,
  identityPrefix: "imessage" | "photon",
  models: () => Promise<{ claudeModel: string; codexModel: string }>,
) {
  const input = ImessageCommandSchema.parse(rawCommand);
  validateAgentChatIngressTimestamp(
    input.submittedAt,
    new Date().toISOString(),
  );
  const action = input.action;
  if (action.kind === "help") return makeMessage(IMESSAGE_HELP);
  const source = {
    kind: "imessage" as const,
    conversationId: input.conversationId,
  };
  if (action.kind === "new") {
    const digest = new Bun.CryptoHasher("sha256")
      .update(input.messageId)
      .digest("hex");
    const request = {
      turnId: `${identityPrefix}-${digest}`,
      prompt: action.prompt,
      submittedAt: input.submittedAt,
      source,
      sourceSequence: input.sourceSequence,
      sourceEpoch: input.sourceEpoch,
    };
    const config = await models();
    return PreparedImessageCommandSchema.parse({
      kind: "turn",
      command: {
        kind: "new",
        request,
        config: {
          chatId: `chat-${identityPrefix}-${digest}`,
          title: agentChatTitleFromPrompt(action.prompt),
          provider: action.provider,
          model:
            action.provider === "claude"
              ? config.claudeModel
              : config.codexModel,
          origin: source,
          createdAt: input.submittedAt,
          maxTurnsPerMessage: 24,
        },
      },
    });
  }
  return await withBoundedTemporalClient(
    undefined,
    IMESSAGE_CHAT_TEMPORAL_DEADLINE_MS,
    async (temporal) => {
      const client = temporal.workflow;
      if (action.kind === "list") {
        const chats = await listAgentChats(client);
        const recent = chats
          .toSorted(
            (left, right) =>
              Date.parse(right.updatedAt) - Date.parse(left.updatedAt),
          )
          .slice(0, 20);
        return makeMessage(
          recent.length === 0
            ? "No recent durable chats. Use /new claude <prompt> or /new codex <prompt>."
            : recent
                .map(
                  (chat) =>
                    `${chat.config.chatId} — ${chat.config.provider}: ${chat.config.title}`,
                )
                .join("\n"),
        );
      }
      if (action.kind === "use") {
        const chat = await getAgentChat(client, action.chatId);
        if (chat === undefined)
          return makeMessage(
            `Unknown chat: ${action.chatId}. Use /chats to list recent chats.`,
          );
        const selected = await bindAgentChat(client, source, action.chatId, {
          updatedAt: input.submittedAt,
          sourceSequence: input.sourceSequence,
          sourceEpoch: input.sourceEpoch,
        });
        return makeMessage(
          `Selected ${selected.config.chatId}. Send ordinary text to continue.`,
        );
      }
      const digest = new Bun.CryptoHasher("sha256")
        .update(input.messageId)
        .digest("hex");
      const request = {
        turnId: `${identityPrefix}-${digest}`,
        prompt: action.prompt,
        submittedAt: input.submittedAt,
        source,
        sourceSequence: input.sourceSequence,
        sourceEpoch: input.sourceEpoch,
      };
      const chat =
        action.chatId === undefined
          ? await resolveAgentChatBinding(client, source)
          : await getAgentChat(client, action.chatId);
      if (chat === undefined)
        return makeMessage(
          action.chatId === undefined
            ? `No selected chat. ${IMESSAGE_HELP}`
            : `Unknown chat: ${action.chatId}. Use /chats to list recent chats.`,
        );
      return PreparedImessageCommandSchema.parse({
        kind: "turn",
        command: { kind: "continue", chatId: chat.config.chatId, request },
      });
    },
  );
}
