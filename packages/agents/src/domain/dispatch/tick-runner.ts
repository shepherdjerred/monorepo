import type { WorkerVitalsRecord } from "#shared/contract.ts";
import type {
  DispatchProvider,
  DispatchTickResult,
  ProviderQuotaSnapshot,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  ExecutionRuntime,
  RuntimeWorkerConfig,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import type {
  DispatchAgentsPort,
  DispatchAssignmentsPort,
  ForumResourceLease,
  StoredAssignment,
} from "#domain/dispatch/ports.ts";
import { buildAssignmentPrompt } from "#domain/dispatch/prompt-builder.ts";
import { rankProviders } from "#domain/dispatch/provider-ranking.ts";
import { inferRequiredPlatform } from "#domain/dispatch/reconcile.ts";
import { selectWorker } from "#domain/dispatch/worker-scheduler.ts";

function updateLocalVitalsDispatchedAt(
  vitalsByMachine: Map<string, WorkerVitalsRecord>,
  worker: RuntimeWorkerConfig,
  now: Date,
): void {
  const iso = now.toISOString();
  const direct = vitalsByMachine.get(worker.id);
  if (direct !== undefined) {
    vitalsByMachine.set(worker.id, {
      ...direct,
      lastDispatchedAt: iso,
      updatedAt: iso,
    });
    return;
  }
  for (const [key, value] of vitalsByMachine.entries()) {
    if (value.hostname === worker.id || value.hostname === worker.host) {
      vitalsByMachine.set(key, {
        ...value,
        lastDispatchedAt: iso,
        updatedAt: iso,
      });
      return;
    }
  }
}

function replaceActiveAssignment(
  activeAssignments: StoredAssignment[],
  id: string,
  next: StoredAssignment | null,
): void {
  const idx = activeAssignments.findIndex((item) => item.id === id);
  if (idx === -1) return;
  if (next === null) {
    activeAssignments.splice(idx, 1);
  } else {
    activeAssignments[idx] = next;
  }
}

async function dispatchSingleQueued(params: {
  readonly assignment: StoredAssignment;
  readonly worker: RuntimeWorkerConfig;
  readonly provider: DispatchProvider;
  readonly now: Date;
  readonly assignments: DispatchAssignmentsPort;
  readonly agents: DispatchAgentsPort;
  readonly runtime: ExecutionRuntime;
  readonly activeAssignments: StoredAssignment[];
  readonly vitalsByMachine: Map<string, WorkerVitalsRecord>;
  readonly errors: string[];
}): Promise<boolean> {
  const { assignment, worker, provider, now, assignments, agents, runtime } =
    params;
  const claimed = await assignments.update(
    assignment.id,
    {
      expectedStatus: "queued",
      status: "dispatching",
      provider,
      workerMachine: worker.id,
      lastError: null,
    },
    now,
  );

  if (claimed === null) {
    // Cancelled or claimed elsewhere since the tick listed it: never start it.
    replaceActiveAssignment(params.activeAssignments, assignment.id, null);
    return false;
  }

  const prompt = buildAssignmentPrompt({
    issueIdentifier: assignment.issueIdentifier,
    issueTitle: assignment.issueTitle,
    issueDescription: assignment.issueDescription,
    note: assignment.note,
    resourceLocks: assignment.resourceLocks,
  });
  const started = await runtime.startRun({
    worker,
    assignmentId: assignment.id,
    issueIdentifier: assignment.issueIdentifier,
    provider,
    prompt,
    title: assignment.issueTitle ?? assignment.issueIdentifier,
    labels: {
      "agent.assignment": assignment.id,
      "agent.issue": assignment.issueIdentifier,
      "agent.initiator": "machine",
    },
  });

  if (!started.ok) {
    const message = started.error ?? "startRun failed";
    params.errors.push(`${assignment.issueIdentifier}: ${message}`);
    await assignments.update(
      assignment.id,
      {
        expectedStatus: "dispatching",
        status: "failed",
        lastError: message,
        completedAt: now,
      },
      now,
    );
    replaceActiveAssignment(params.activeAssignments, assignment.id, null);
    return false;
  }

  const running = await assignments.update(
    assignment.id,
    {
      expectedStatus: "dispatching",
      status: "running",
      provider,
      workerMachine: worker.id,
      sessionRef: started.sessionRef,
      workspaceRef: started.workspaceRef,
      branch: started.branch,
      dispatchedAt: now,
      lastError: null,
    },
    now,
  );
  await agents.touchWorkerDispatchedAt(worker.id, now);
  updateLocalVitalsDispatchedAt(params.vitalsByMachine, worker, now);

  replaceActiveAssignment(params.activeAssignments, assignment.id, running);
  if (running === null) {
    // Cancelled while the session was starting. Stop it, and keep its location
    // on the row because the session itself stays open.
    const stopped =
      started.sessionRef === null
        ? { ok: false, error: "no session reference" }
        : await runtime.stopRun({ worker, sessionRef: started.sessionRef });
    const outcome = stopped.ok
      ? "was stopped"
      : `may still be running: ${stopped.error ?? "stop failed"}`;
    await assignments.update(
      assignment.id,
      {
        sessionRef: started.sessionRef,
        workspaceRef: started.workspaceRef,
        branch: started.branch,
        dispatchedAt: now,
      },
      now,
    );
    params.errors.push(
      `${assignment.issueIdentifier}: assignment changed while starting; session ${started.sessionRef ?? "unknown"} on ${worker.id} ${outcome}`,
    );
    return false;
  }
  return true;
}

export async function dispatchQueuedAssignments(params: {
  readonly queued: readonly StoredAssignment[];
  readonly maxDispatches: number;
  readonly quotas: readonly ProviderQuotaSnapshot[];
  readonly vitals: readonly WorkerVitalsRecord[];
  readonly forumLeases: readonly ForumResourceLease[];
  readonly workers: readonly RuntimeWorkerConfig[];
  readonly probesByMachine: ReadonlyMap<string, WorkerProbeResult>;
  readonly activeAssignments: StoredAssignment[];
  readonly assignments: DispatchAssignmentsPort;
  readonly agents: DispatchAgentsPort;
  readonly runtime: ExecutionRuntime;
  readonly now: Date;
}): Promise<{
  readonly dispatched: DispatchTickResult["dispatched"];
  readonly errors: string[];
}> {
  const vitalsByMachine = new Map(
    params.vitals.map((entry) => [entry.machineId, entry]),
  );
  const dispatched: DispatchTickResult["dispatched"] = [];
  const errors: string[] = [];

  for (const assignment of params.queued) {
    if (dispatched.length >= params.maxDispatches) break;
    const ranked = rankProviders(
      params.quotas,
      {
        effort: assignment.issueEffort,
        kind: assignment.issueKind,
        labels: assignment.issueLabels,
        title: assignment.issueTitle,
        description: assignment.issueDescription,
      },
      assignment.requestedProvider,
      params.now,
    );
    if (ranked.selected === null) continue;

    const workerPick = selectWorker({
      workers: params.workers,
      vitalsByMachine,
      probesByMachine: params.probesByMachine,
      activeAssignments: params.activeAssignments,
      forumLeases: params.forumLeases,
      requestedWorker: assignment.requestedWorker,
      requestedLocks: assignment.resourceLocks,
      requiredPlatform: inferRequiredPlatform(assignment),
      now: params.now,
    });
    if (workerPick.selected === null) continue;

    const ok = await dispatchSingleQueued({
      assignment,
      worker: workerPick.selected,
      provider: ranked.selected,
      now: params.now,
      assignments: params.assignments,
      agents: params.agents,
      runtime: params.runtime,
      activeAssignments: params.activeAssignments,
      vitalsByMachine,
      errors,
    });
    if (ok) {
      dispatched.push({
        assignmentId: assignment.id,
        issueIdentifier: assignment.issueIdentifier,
        provider: ranked.selected,
        worker: workerPick.selected.id,
      });
    }
  }

  return { dispatched, errors };
}
