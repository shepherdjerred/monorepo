import { deprecatePatch } from "@temporalio/workflow";
import {
  ScoutQueueCanaryInputSchema,
  ScoutActiveBackgroundJobKindSchema,
  ScoutQueueCanaryProbeResultSchema,
  type ScoutQueueCanaryInput,
  type ScoutQueueCanaryProbeResult,
} from "#src/contracts.ts";
import { queueProbeActivities } from "./activity-options.ts";
import {
  assertScoutQueueCanaryProbe,
  scoutQueueCanaryProbeRoutes,
} from "#src/identifiers.ts";
import { setWorkflowPhase } from "#src/workflow-ui-interceptor.ts";

export async function scoutQueueCanaryWorkflow(
  rawInput: ScoutQueueCanaryInput,
): Promise<ScoutQueueCanaryProbeResult[]> {
  const raw: unknown = rawInput;
  const input = ScoutQueueCanaryInputSchema.parse(raw);
  deprecatePatch("scout-queue-canary-background-kinds-v4");
  for (const kind of input.backgroundJobKinds ?? []) {
    ScoutActiveBackgroundJobKindSchema.parse(kind);
  }
  setWorkflowPhase("**Phase:** probing every Scout Activity queue");
  // Probe each queue class on its reserved `-probe` sibling queue. The work
  // queues run real work under small slot budgets — `background` and `lake`
  // have one slot each — so a probe dispatched onto one waited behind whatever
  // Activity held the slot, and the release gate timed out on load rather than
  // on the candidate (AI-544). The sibling worker shares the work queue's
  // process and Activity code but owns its slot, and its probe attests that
  // the work-queue worker beside it is running.
  deprecatePatch("scout-queue-canary-reserved-probe-slots");
  const results = await probeReservedQueues(input);
  return results.map((result) => ({
    ...result,
    backgroundJobKinds:
      input.backgroundJobKinds === undefined
        ? undefined
        : ScoutActiveBackgroundJobKindSchema.options,
  }));
}

async function probeReservedQueues(
  input: ScoutQueueCanaryInput,
): Promise<ScoutQueueCanaryProbeResult[]> {
  const routes = scoutQueueCanaryProbeRoutes(input.stage, {
    includeGateway: input.includeGateway === true,
    reservedProbeSlots: true,
  });
  const results = await Promise.all(
    routes.map((route) =>
      queueProbeActivities(route.dispatchTaskQueue).probeQueue({
        ...input,
        queueClass: route.queueClass,
      }),
    ),
  );
  for (const [index, route] of routes.entries()) {
    assertScoutQueueCanaryProbe(
      route,
      ScoutQueueCanaryProbeResultSchema.parse(results[index]),
    );
  }
  return results;
}
