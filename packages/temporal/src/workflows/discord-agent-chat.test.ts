import { TestWorkflowEnvironment } from "@temporalio/testing";
import { Worker } from "@temporalio/worker";
import { describe, expect, test } from "vitest";
import type {
  DeliverDiscordAgentChatMessageInput,
  DiscordAgentChatActivityInput,
  DiscordAgentChatCommand,
} from "#shared/agent/agent-chat-discord.ts";
import { DISCORD_AGENT_CHAT_DELIVERY_TIMEOUT_MS } from "#shared/agent/agent-chat-discord.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS,
  AGENT_CHAT_INGRESS_ADMISSION_TIMEOUT_MS,
  AGENT_CHAT_INGRESS_MAX_ATTEMPTS,
  AGENT_CHAT_INGRESS_WAIT_TIMEOUT_MS,
} from "#shared/agent/agent-chat.ts";
import { workflowBundleFor } from "#workflows/testing/test-bundle.ts";

const COMMAND: DiscordAgentChatCommand = {
  kind: "continue",
  interactionId: "123456789012345678",
  channelId: "223456789012345678",
  chatId: "scheduled-chat",
  prompt: "Continue the investigation.",
  submittedAt: "2026-09-14T22:00:00.000Z",
};

describe("discordAgentChatWorkflow", () => {
  test("checkpoints the command result before idempotent message delivery", async () => {
    const environment = await TestWorkflowEnvironment.createTimeSkipping();
    const deliveries: DeliverDiscordAgentChatMessageInput[] = [];
    let activityInput: DiscordAgentChatActivityInput | undefined;
    const workflowWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowBundle: await workflowBundleFor(
        new URL("index.ts", import.meta.url).pathname,
      ),
    });
    const commandWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.AGENT_CHAT_INGRESS,
      activities: {
        executeDiscordAgentChatCommand: (
          input: DiscordAgentChatActivityInput,
        ) => {
          activityInput = input;
          return {
            messages: ["first chunk", "second chunk"],
          };
        },
      },
    });
    const deliveryWorker = await Worker.create({
      connection: environment.nativeConnection,
      taskQueue: TASK_QUEUES.AGENT_CHAT_DELIVERY,
      activities: {
        deliverDiscordAgentChatMessage: (
          input: DeliverDiscordAgentChatMessageInput,
        ) => {
          deliveries.push(input);
        },
      },
    });
    const activityRuns = [commandWorker.run(), deliveryWorker.run()];
    const workflowId = `discord-agent-chat-test-${crypto.randomUUID()}`;
    try {
      await workflowWorker.runUntil(
        environment.client.workflow.execute("discordAgentChatWorkflow", {
          workflowId,
          taskQueue: TASK_QUEUES.WORKFLOWS,
          args: [COMMAND],
        }),
      );
      const history = await environment.client.workflow
        .getHandle(workflowId)
        .fetchHistory();
      const commandActivity = history.events?.find(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ===
          "executeDiscordAgentChatCommand",
      );
      expect(
        Number(
          commandActivity?.activityTaskScheduledEventAttributes
            ?.startToCloseTimeout?.seconds,
        ),
      ).toBe(AGENT_CHAT_COMMAND_WAIT_TIMEOUT_MS / 1000);
      expect(
        Number(
          commandActivity?.activityTaskScheduledEventAttributes
            ?.scheduleToCloseTimeout?.seconds,
        ),
      ).toBe(AGENT_CHAT_INGRESS_WAIT_TIMEOUT_MS / 1000);
      expect(
        commandActivity?.activityTaskScheduledEventAttributes?.retryPolicy
          ?.maximumAttempts,
      ).toBe(AGENT_CHAT_INGRESS_MAX_ATTEMPTS);
      const description = await environment.client.workflow
        .getHandle(workflowId)
        .describe();
      expect(activityInput?.providerStartDeadline).toBe(
        new Date(
          description.startTime.getTime() +
            AGENT_CHAT_INGRESS_ADMISSION_TIMEOUT_MS,
        ).toISOString(),
      );
      const deliveryActivity = history.events?.find(
        (event) =>
          event.activityTaskScheduledEventAttributes?.activityType?.name ===
          "deliverDiscordAgentChatMessage",
      );
      expect(
        Number(
          deliveryActivity?.activityTaskScheduledEventAttributes
            ?.scheduleToCloseTimeout?.seconds,
        ),
      ).toBe(DISCORD_AGENT_CHAT_DELIVERY_TIMEOUT_MS / 1000);
      expect(
        deliveryActivity?.activityTaskScheduledEventAttributes?.taskQueue?.name,
      ).toBe(TASK_QUEUES.AGENT_CHAT_DELIVERY);
    } finally {
      commandWorker.shutdown();
      deliveryWorker.shutdown();
      await Promise.all(activityRuns);
      await environment.teardown();
    }

    expect(deliveries).toEqual([
      {
        channelId: COMMAND.channelId,
        content: "first chunk",
        nonce: `${COMMAND.interactionId}00`,
      },
      {
        channelId: COMMAND.channelId,
        content: "second chunk",
        nonce: `${COMMAND.interactionId}01`,
      },
    ]);
  }, 60_000);
});
