import { z } from "zod";
import { withTemporalClient } from "#scripts/temporal-client.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { WorkerBuildIdSchema } from "#shared/infra/temporal-bootstrap.ts";
import type { workerDeploymentCanaryWorkflow } from "#workflows/index.ts";
import { requiredArgument } from "#scripts/cli-arguments.ts";

const ArgumentsSchema = z.object({
  deploymentName: z.string().min(1),
  buildId: WorkerBuildIdSchema,
  namespace: z.string().min(1),
  routing: z.enum(["pinned", "normal"]),
});

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const input = ArgumentsSchema.parse({
    deploymentName: requiredArgument(args, "--deployment-name"),
    buildId: requiredArgument(args, "--build-id"),
    namespace: requiredArgument(args, "--namespace"),
    routing: args.includes("--routing")
      ? requiredArgument(args, "--routing")
      : "pinned",
  });
  await withTemporalClient(
    { requireAddress: true, namespace: input.namespace },
    async (client) => {
      const workflowId = `worker-deployment-canary-${input.buildId}-${crypto.randomUUID()}`;
      const handle = await client.workflow.start<
        typeof workerDeploymentCanaryWorkflow
      >("workerDeploymentCanaryWorkflow", {
        workflowId,
        taskQueue: TASK_QUEUES.WORKFLOWS,
        args: [input],
        workflowExecutionTimeout: "5 minutes",
        ...(input.routing === "pinned"
          ? {
              versioningOverride: {
                pinnedTo: {
                  deploymentName: input.deploymentName,
                  buildId: input.buildId,
                },
              },
            }
          : {}),
      });
      await handle.result();
      console.warn(
        JSON.stringify({
          deploymentName: input.deploymentName,
          buildId: input.buildId,
          workflowId,
          runId: handle.firstExecutionRunId,
          outcome: "passed",
          routing: input.routing,
        }),
      );
    },
  );
}

try {
  await main();
} catch (error: unknown) {
  console.error(error);
  process.exitCode = 1;
}
