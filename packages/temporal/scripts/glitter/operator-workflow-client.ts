import { Client, Connection } from "@temporalio/client";
import { temporalConnectionOptions } from "#lib/temporal-connection.ts";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import { parseTemporalNamespace } from "#shared/infra/temporal-namespace.ts";

/**
 * Shared plumbing for the operator CLIs that start central workflows
 * (`discord-archive:operate`, `glitter:operate`).
 */

const DEFAULT_TEMPORAL_ADDRESS =
  "temporal-server.temporal.svc.cluster.local:7233";

/** Parses `--name=value` arguments; anything else calls `usage`. */
export function parseOperatorFlags(
  argv: readonly string[],
  usage: () => never,
): Record<string, string> {
  const parsed: Record<string, string> = {};
  for (const argument of argv) {
    const match = /^--([^=]+)=(.+)$/.exec(argument);
    if (match?.[1] === undefined || match[2] === undefined) {
      usage();
    }
    parsed[match[1]] = match[2];
  }
  return parsed;
}

export async function connectOperatorClient(): Promise<Client> {
  const connection = await Connection.connect(
    temporalConnectionOptions({
      environment: Bun.env,
      defaultAddress: DEFAULT_TEMPORAL_ADDRESS,
    }),
  );
  const namespace = parseTemporalNamespace(Bun.env["TEMPORAL_NAMESPACE"]);
  return new Client({ connection, namespace });
}

export async function startOperatorWorkflow(input: {
  client: Client;
  workflowType: string;
  workflowId: string;
  args: unknown[];
}) {
  const handle = await input.client.workflow.start(input.workflowType, {
    args: input.args,
    taskQueue: TASK_QUEUES.WORKFLOWS,
    workflowId: input.workflowId,
  });
  console.warn(
    JSON.stringify({
      workflowId: handle.workflowId,
      runId: handle.firstExecutionRunId,
    }),
  );
  return handle;
}
