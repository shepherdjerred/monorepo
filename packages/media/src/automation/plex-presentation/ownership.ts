import { ScheduleNotFoundError } from "@temporalio/client";
import {
  PRESENTATION_SCHEDULE_ID,
  PRESENTATION_SYNC_WORKFLOW,
} from "#shared/plex-presentation/contract.ts";

export type PresentationExecution = { workflowId: string; runId: string };
type OwnershipSource = {
  namespace: string;
  schedule: (id: string) => Promise<{
    state: { paused: boolean };
    action: { workflowType: string };
    info: {
      runningActions: {
        workflow: { workflowId: string; firstExecutionRunId: string };
      }[];
    };
  }>;
  runningKometa: () => Promise<number>;
};

/** A manual start, duplicated run, paused schedule or unavailable visibility
 * system never substitutes for the approved schedule transfer. */
export async function assertPresentationOwnership(
  source: OwnershipSource,
  execution: PresentationExecution,
) {
  if (source.namespace !== "prod")
    throw new Error("Missing production presentation authority");
  const active = await source.schedule(PRESENTATION_SCHEDULE_ID);
  const [only] = active.info.runningActions;
  if (
    active.state.paused ||
    active.action.workflowType !== PRESENTATION_SYNC_WORKFLOW ||
    active.info.runningActions.length !== 1 ||
    only?.workflow.workflowId !== execution.workflowId ||
    only.workflow.firstExecutionRunId !== execution.runId
  )
    throw new Error("Missing exclusive Media presentation schedule");
  try {
    await source.schedule("kometa-daily");
    throw new Error("Kometa still owns Plex presentation");
  } catch (error) {
    if (!(error instanceof ScheduleNotFoundError)) throw error;
  }
  if ((await source.runningKometa()) !== 0)
    throw new Error("Kometa has not drained");
}
