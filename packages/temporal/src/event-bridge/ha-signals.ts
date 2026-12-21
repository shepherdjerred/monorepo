import type { Client } from "@temporalio/client";
import { WorkflowIdReusePolicy } from "@temporalio/client";
import type { Duration } from "@temporalio/common";
import type { HomeAssistantRestClient } from "@shepherdjerred/home-assistant";
import { TASK_QUEUES } from "#shared/task-queues.ts";
import {
  CHRISTMAS_TREE_TRIGGER_SIGNAL,
  RECONCILE_CHRISTMAS_TREE_WORKFLOW_ID,
  type ChristmasTreeTrigger,
} from "#shared/infra/christmas-tree.ts";
import { firstUnavailableRoborock } from "#shared/infra/roborock.ts";

const RECONCILE_LOCK_WORKFLOW_ID = "reconcile-lock";
const RECONCILE_CLIMATE_WORKFLOW_ID = "reconcile-climate";
const PRESENCE_CHANGED_SIGNAL = "presenceChanged";
const RECONCILE_ROBOROCK_WORKFLOW_ID = "reconcile-roborock";
const ROBOROCK_UNAVAILABLE_SIGNAL = "roborockUnavailable";

export async function signalSingletonWorkflow(
  client: Client,
  workflowType: string,
  options: {
    workflowId: string;
    signal: string;
    signalArgs: unknown[];
    workflowExecutionTimeout?: Duration;
  },
  failureTarget: string,
): Promise<void> {
  try {
    await client.workflow.signalWithStart(workflowType, {
      taskQueue: TASK_QUEUES.WORKFLOWS,
      workflowId: options.workflowId,
      workflowIdReusePolicy: WorkflowIdReusePolicy.ALLOW_DUPLICATE,
      ...(options.workflowExecutionTimeout !== undefined && {
        workflowExecutionTimeout: options.workflowExecutionTimeout,
      }),
      signal: options.signal,
      signalArgs: options.signalArgs,
    });
  } catch (error: unknown) {
    // Fail fast: surface the failure instead of silently proceeding with HA
    // state un-reconciled. The HA event client wraps handlers in
    // `Promise.resolve(handler()).catch(emitError)`, so this propagates as a
    // logged subscription error rather than crashing the worker.
    const detail = error instanceof Error ? error.message : String(error);
    console.error(`Failed to signal ${failureTarget}: ${detail}`);
    throw error;
  }
}

export async function signalRoborockReconciler(client: Client): Promise<void> {
  await signalSingletonWorkflow(
    client,
    "reconcileRoborock",
    {
      workflowId: RECONCILE_ROBOROCK_WORKFLOW_ID,
      workflowExecutionTimeout: "60 minutes",
      signal: ROBOROCK_UNAVAILABLE_SIGNAL,
      signalArgs: [],
    },
    "reconcileRoborock",
  );
}

/** Reconcile current Roborock availability after startup or WebSocket reconnect. */
export async function syncRoborockStates(
  client: Client,
  rest: HomeAssistantRestClient,
): Promise<void> {
  const states = await rest.getStates();
  if (firstUnavailableRoborock(states) !== undefined) {
    await signalRoborockReconciler(client);
  }
}

export async function bumpLockReconciler(client: Client): Promise<void> {
  await signalSingletonWorkflow(
    client,
    "reconcileLock",
    {
      workflowId: RECONCILE_LOCK_WORKFLOW_ID,
      workflowExecutionTimeout: "30 minutes",
      signal: PRESENCE_CHANGED_SIGNAL,
      signalArgs: [],
    },
    "reconcileLock",
  );
}

/** Re-apply occupied climate after a presence edge, startup, or reconnect. */
export async function signalClimateReconciler(client: Client): Promise<void> {
  await signalSingletonWorkflow(
    client,
    "reconcileClimate",
    {
      workflowId: RECONCILE_CLIMATE_WORKFLOW_ID,
      workflowExecutionTimeout: "10 minutes",
      signal: PRESENCE_CHANGED_SIGNAL,
      signalArgs: [],
    },
    "reconcileClimate",
  );
}

/** Reconcile the seasonal Christmas tree after presence edges, light-off, or reconnect. */
export async function signalChristmasTreeReconciler(
  client: Client,
  trigger: ChristmasTreeTrigger = "sync",
): Promise<void> {
  await signalSingletonWorkflow(
    client,
    "reconcileChristmasTree",
    {
      workflowId: RECONCILE_CHRISTMAS_TREE_WORKFLOW_ID,
      workflowExecutionTimeout: "10 minutes",
      signal: CHRISTMAS_TREE_TRIGGER_SIGNAL,
      signalArgs: [trigger],
    },
    "reconcileChristmasTree",
  );
}
