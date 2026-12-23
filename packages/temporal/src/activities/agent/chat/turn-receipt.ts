import { Context } from "@temporalio/activity";
import { withBoundedTemporalClient } from "#client";
import { AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS } from "#shared/agent/agent-chat.ts";
import {
  locateAgentChatRun as locateRun,
  dispatchPinnedAgentChatTurn as dispatchPinned,
} from "#lib/agent-chat-receipts.ts";
import type {
  AgentChatReceiptInput,
  AgentChatPinnedTurn,
  AgentChatReceiptActivities,
} from "#shared/agent/agent-chat-receipt.ts";

/** Strictly below `locateActivities`'s 1-minute `startToCloseTimeout`. */
const LOCATE_AGENT_CHAT_RUN_DEADLINE_MS = 45_000;
/** Strictly below `dispatchActivities`'s `AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS` `startToCloseTimeout`. */
const DISPATCH_PINNED_TURN_DEADLINE_MS =
  AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS - 30_000;

export async function locateAgentChatRun(
  input: AgentChatReceiptInput,
): Promise<string> {
  return await withBoundedTemporalClient(
    undefined,
    LOCATE_AGENT_CHAT_RUN_DEADLINE_MS,
    async (client) => await locateRun(client.workflow, input),
  );
}

export async function dispatchPinnedAgentChatTurn(input: AgentChatPinnedTurn) {
  const context = Context.current();
  const heartbeat = (): void => {
    context.heartbeat({ phase: "pinned-turn", runId: input.runId });
  };
  heartbeat();
  const timer = setInterval(heartbeat, 20_000);
  try {
    return await withBoundedTemporalClient(
      undefined,
      DISPATCH_PINNED_TURN_DEADLINE_MS,
      async (client) =>
        await client.withAbortSignal(context.cancellationSignal, async () =>
          dispatchPinned(client.workflow, input),
        ),
    );
  } finally {
    clearInterval(timer);
  }
}

export const agentChatReceiptActivities: AgentChatReceiptActivities = {
  locateAgentChatRun,
  dispatchPinnedAgentChatTurn,
};
