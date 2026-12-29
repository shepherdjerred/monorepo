import { z } from "zod";
import { TASK_QUEUES, type TaskQueue } from "#shared/task-queues.ts";

export const WorkflowWorkerRoleSchema = z.enum([
  "workflows",
  "delivery-workflows",
]);

export type WorkflowWorkerRole = z.infer<typeof WorkflowWorkerRoleSchema>;

export type WorkflowWorkerDefinition = {
  kind: "workflow";
  role: WorkflowWorkerRole;
  taskQueue: TaskQueue;
  maxConcurrentWorkflowTaskExecutions?: number;
};

export const WORKFLOW_WORKER_DEFINITIONS: readonly WorkflowWorkerDefinition[] =
  [
    {
      kind: "workflow",
      role: "delivery-workflows",
      taskQueue: TASK_QUEUES.DELIVERY_WORKFLOWS,
      maxConcurrentWorkflowTaskExecutions: 4,
    },
    {
      kind: "workflow",
      role: "workflows",
      taskQueue: TASK_QUEUES.WORKFLOWS,
      maxConcurrentWorkflowTaskExecutions: 8,
    },
  ];

export function parseWorkflowWorkerRole(
  value: string | undefined,
): WorkflowWorkerRole {
  return WorkflowWorkerRoleSchema.parse(value);
}

export function getWorkflowWorkerDefinition(
  role: WorkflowWorkerRole,
): WorkflowWorkerDefinition {
  const definition = WORKFLOW_WORKER_DEFINITIONS.find(
    (entry) => entry.role === role,
  );
  if (definition === undefined) {
    throw new Error(
      `No workflow worker definition registered for role ${role}`,
    );
  }
  return definition;
}
