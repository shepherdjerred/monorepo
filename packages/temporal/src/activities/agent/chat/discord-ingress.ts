import { ApplicationFailure, Context } from "@temporalio/activity";
import { REST } from "discord.js";
import { chunkGraphemes } from "@shepherdjerred/text";
import { z } from "zod/v4";
import { withBoundedTemporalClient } from "#client";
import { AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS } from "#shared/agent/agent-chat.ts";
import { continueAgentChat, runAgentChatTurn } from "#lib/agent-chat-client.ts";
import {
  DISCORD_MESSAGE_LIMIT,
  DeliverDiscordAgentChatMessageInputSchema,
  DiscordAgentChatActivityInputSchema,
  DiscordAgentChatCommandResultSchema,
  DiscordAgentChatCommandSchema,
  discordAgentChatConfig,
  discordAgentChatSource,
  type DeliverDiscordAgentChatMessageInput,
  type DiscordAgentChatActivityInput,
  type DiscordAgentChatCommandResult,
} from "#shared/agent/agent-chat-discord.ts";

const HEARTBEAT_INTERVAL_MS = 20_000;
const DISCORD_DELIVERY_REQUEST_TIMEOUT_MS = 25_000;
/** Strictly below `commandActivities`'s `AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS` `startToCloseTimeout`. */
const DISCORD_AGENT_CHAT_DEADLINE_MS =
  AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS - 30_000;
const DiscordRestErrorSchema = z.object({
  status: z.number().int().min(400).max(599),
});

function requiredEnvironment(name: string): string {
  const value = Bun.env[name];
  if (value === undefined || value === "") {
    throw new Error(`${name} is required for Discord agent chat delivery`);
  }
  return value;
}

export function chunkDiscordAgentChatText(text: string): string[] {
  return text.length === 0
    ? ["(Agent returned no text.)"]
    : chunkGraphemes(text, DISCORD_MESSAGE_LIMIT);
}

export async function executeDiscordAgentChatCommand(
  rawInput: DiscordAgentChatActivityInput,
): Promise<DiscordAgentChatCommandResult> {
  const input = DiscordAgentChatActivityInputSchema.parse(rawInput);
  const command = DiscordAgentChatCommandSchema.parse(input.command);
  const context = Context.current();
  const heartbeat = (): void => {
    context.heartbeat({
      phase: "agent-chat",
      interactionId: command.interactionId,
    });
  };
  heartbeat();
  const heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
  try {
    const source = discordAgentChatSource(command);
    const request = {
      turnId: `discord-${command.interactionId}`,
      prompt: command.prompt,
      submittedAt: command.submittedAt,
      providerStartDeadline: input.providerStartDeadline,
      source,
      sourceSequence: command.interactionId,
    };
    const result = await withBoundedTemporalClient(
      undefined,
      DISCORD_AGENT_CHAT_DEADLINE_MS,
      async (client) =>
        await client.withAbortSignal(context.cancellationSignal, async () =>
          command.kind === "new"
            ? await runAgentChatTurn({
                client: client.workflow,
                config: discordAgentChatConfig(command),
                request,
                bindSource: true,
              })
            : await continueAgentChat({
                client: client.workflow,
                request,
                chatId: command.chatId,
              }),
        ),
    );
    return DiscordAgentChatCommandResultSchema.parse({
      messages: chunkDiscordAgentChatText(result.finalText),
    });
  } finally {
    clearInterval(heartbeatTimer);
  }
}

export async function deliverDiscordAgentChatMessage(
  rawInput: DeliverDiscordAgentChatMessageInput,
): Promise<void> {
  const input = DeliverDiscordAgentChatMessageInputSchema.parse(rawInput);
  const context = Context.current();
  const requestSignal = AbortSignal.any([
    context.cancellationSignal,
    AbortSignal.timeout(DISCORD_DELIVERY_REQUEST_TIMEOUT_MS),
  ]);
  const rest = new REST({ version: "10" }).setToken(
    requiredEnvironment("AGENT_CHAT_DISCORD_TOKEN"),
  );
  try {
    await rest.post(`/channels/${input.channelId}/messages`, {
      body: {
        content: input.content,
        allowed_mentions: { parse: [] },
        nonce: input.nonce,
        enforce_nonce: true,
      },
      signal: requestSignal,
    });
  } catch (error: unknown) {
    const parsed = DiscordRestErrorSchema.safeParse(error);
    if (
      parsed.success &&
      parsed.data.status >= 400 &&
      parsed.data.status < 500 &&
      parsed.data.status !== 408 &&
      parsed.data.status !== 429
    ) {
      throw ApplicationFailure.nonRetryable(
        `Discord permanently rejected agent chat delivery with HTTP ${String(parsed.data.status)}`,
        "DiscordAgentChatDeliveryRejected",
      );
    }
    throw error;
  }
}

export const discordAgentChatActivities = {
  executeDiscordAgentChatCommand,
  deliverDiscordAgentChatMessage,
};
