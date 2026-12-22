import type {
  AssignmentStatus,
  DispatchProvider,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  AssignmentUpdatePatch,
  DispatchAssignmentsPort,
} from "#domain/dispatch/ports.ts";

export type AssignmentsStore = DispatchAssignmentsPort & {
  readonly enqueue: DispatchAssignmentsPort["enqueue"];
};

export type ScalarAssignmentUpdate = {
  status?: AssignmentStatus;
  provider?: DispatchProvider | null;
  workerMachine?: string | null;
  sessionRef?: string | null;
  workspaceRef?: string | null;
  branch?: string | null;
  prNumber?: number | null;
  prUrl?: string | null;
  questionSummary?: string | null;
  lastError?: string | null;
};

export function pickScalarAssignmentPatch(
  patch: AssignmentUpdatePatch,
): ScalarAssignmentUpdate {
  const out: ScalarAssignmentUpdate = {};
  if (patch.status !== undefined) out.status = patch.status;
  if (patch.provider !== undefined) out.provider = patch.provider;
  if (patch.workerMachine !== undefined)
    out.workerMachine = patch.workerMachine;
  if (patch.sessionRef !== undefined) out.sessionRef = patch.sessionRef;
  if (patch.workspaceRef !== undefined) out.workspaceRef = patch.workspaceRef;
  if (patch.branch !== undefined) out.branch = patch.branch;
  if (patch.prNumber !== undefined) out.prNumber = patch.prNumber;
  if (patch.prUrl !== undefined) out.prUrl = patch.prUrl;
  if (patch.questionSummary !== undefined) {
    out.questionSummary = patch.questionSummary;
  }
  if (patch.lastError !== undefined) out.lastError = patch.lastError;
  return out;
}
