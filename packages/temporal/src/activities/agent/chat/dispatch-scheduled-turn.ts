import { Context } from "@temporalio/activity";
import { withBoundedTemporalClient } from "#client";
import { runAgentChatTurn } from "#lib/agent-chat-client.ts";
import {
  AGENT_CHAT_SCHEDULE_DISPATCH_TIMEOUT_MS,
  AgentChatTurnResultSchema,
  DispatchScheduledAgentChatTurnInputSchema,
  type AgentChatTurnResult,
  type DispatchScheduledAgentChatTurnInput,
} from "#shared/agent/agent-chat.ts";

const HEARTBEAT_INTERVAL_MS = 20_000;
/** Strictly below `activities`'s `AGENT_CHAT_SCHEDULE_DISPATCH_TIMEOUT_MS` `startToCloseTimeout`. */
const SCHEDULED_AGENT_CHAT_DEADLINE_MS =
  AGENT_CHAT_SCHEDULE_DISPATCH_TIMEOUT_MS - 30_000;

export async function dispatchScheduledAgentChatTurn(
  rawInput: DispatchScheduledAgentChatTurnInput,
): Promise<AgentChatTurnResult> {
  const input = DispatchScheduledAgentChatTurnInputSchema.parse(rawInput);
  const context = Context.current();
  const heartbeat = (): void => {
    context.heartbeat({ phase: "dispatch", chatId: input.config.chatId });
  };
  heartbeat();
  const heartbeatTimer = setInterval(heartbeat, HEARTBEAT_INTERVAL_MS);
  try {
    return await withBoundedTemporalClient(
      undefined,
      SCHEDULED_AGENT_CHAT_DEADLINE_MS,
      async (client) =>
        await client.withAbortSignal(context.cancellationSignal, async () =>
          AgentChatTurnResultSchema.parse(
            await runAgentChatTurn({
              client: client.workflow,
              config: input.config,
              request: input.request,
            }),
          ),
        ),
    );
  } finally {
    clearInterval(heartbeatTimer);
  }
}

export const agentChatDispatchActivities = {
  dispatchScheduledAgentChatTurn,
};
