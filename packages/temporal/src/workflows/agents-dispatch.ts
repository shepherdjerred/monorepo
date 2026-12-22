import { proxyActivities } from "@temporalio/workflow";
import type {
  AgentsDispatchActivities,
  AgentsDispatchTickInput,
  AgentsDispatchTickSummary,
} from "#activities/ops/agents/agents-dispatch.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";

const { runAgentsDispatchTickActivity } =
  proxyActivities<AgentsDispatchActivities>({
    taskQueue: TASK_QUEUES.INFRA,
    startToCloseTimeout: "90 seconds",
    retry: {
      maximumAttempts: 2,
    },
  });

export async function runAgentsDispatchTickWorkflow(
  input?: AgentsDispatchTickInput,
): Promise<AgentsDispatchTickSummary> {
  return runAgentsDispatchTickActivity(input);
}
