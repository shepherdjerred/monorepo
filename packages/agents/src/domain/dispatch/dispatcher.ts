import type {
  AgentAssignmentRecord,
  CancelDispatchInput,
  DeliverGuidanceRequest,
  DeliverGuidanceResponse,
  DispatchStatusResponse,
  DispatchTickInput,
  DispatchTickResult,
  EnqueueDispatchInput,
  EnqueueDispatchResult,
  ForIssueDispatchResponse,
  ForIssuesDispatchResponse,
  TakeOverDispatchInput,
  TakeOverDispatchResponse,
} from "@shepherdjerred/agent-identity/dispatch-contract";
import type {
  ExecutionRuntime,
  RuntimeWorkerConfig,
  WorkerProbeResult,
} from "#domain/execution-runtime.ts";
import {
  isActiveAssignmentStatus,
  toPublicAssignment,
  type DispatchAgentsPort,
  type DispatchAssignmentsPort,
  type ForumLeasesSource,
  type QuotaSource,
  type StoredAssignment,
} from "#domain/dispatch/ports.ts";
import {
  IncidentSweepDriver,
  type IncidentSweepMetrics,
} from "#domain/dispatch/incident-sweep.ts";
import { reconcileRunningAssignments } from "#domain/dispatch/reconcile.ts";
import { dispatchQueuedAssignments } from "#domain/dispatch/tick-runner.ts";
import { buildWorkerSummaries } from "#domain/dispatch/worker-scheduler.ts";

const DEFAULT_MAX_DISPATCHES = 3;
const DEFAULT_RECENT_LIMIT = 50;

export type DispatchControllerOptions = {
  readonly assignments: DispatchAssignmentsPort;
  readonly agents: DispatchAgentsPort;
  readonly runtime: ExecutionRuntime;
  readonly quotas: QuotaSource;
  readonly forumLeases: ForumLeasesSource;
  readonly workers: readonly RuntimeWorkerConfig[];
  readonly enabled?: boolean | undefined;
  readonly autoIntakeEnabled?: boolean | undefined;
  readonly now?: (() => Date) | undefined;
};

export type CancelDispatchResult = {
  readonly cancelled: boolean;
  readonly assignment: AgentAssignmentRecord | null;
};

export class DispatchController {
  private readonly assignments: DispatchAssignmentsPort;
  private readonly agents: DispatchAgentsPort;
  private readonly runtime: ExecutionRuntime;
  private readonly quotas: QuotaSource;
  private readonly forumLeases: ForumLeasesSource;
  private readonly workers: readonly RuntimeWorkerConfig[];
  private readonly enabled: boolean;
  private readonly autoIntakeEnabled: boolean;
  private readonly now: () => Date;
  private readonly lastProbes = new Map<string, WorkerProbeResult>();
  readonly incidentSweep: IncidentSweepDriver;

  constructor(options: DispatchControllerOptions) {
    this.assignments = options.assignments;
    this.agents = options.agents;
    this.runtime = options.runtime;
    this.quotas = options.quotas;
    this.forumLeases = options.forumLeases;
    this.workers = options.workers;
    this.enabled = options.enabled ?? true;
    this.autoIntakeEnabled = options.autoIntakeEnabled ?? false;
    this.now = options.now ?? (() => new Date());
    this.incidentSweep = new IncidentSweepDriver(
      this.runtime,
      this.workers,
      this.now,
    );
  }

  incidentSweepMetrics(): IncidentSweepMetrics | null {
    return this.incidentSweep.metrics();
  }

  private findWorker(workerId: string): RuntimeWorkerConfig | undefined {
    return this.workers.find((worker) => worker.id === workerId);
  }

  private async resolveTargetAssignment(target: {
    readonly assignmentId?: string | undefined;
    readonly issueIdentifier?: string | undefined;
  }): Promise<StoredAssignment | null> {
    if (target.assignmentId !== undefined) {
      return this.assignments.getById(target.assignmentId);
    }
    if (target.issueIdentifier !== undefined) {
      return this.assignments.getActiveByIssue(target.issueIdentifier);
    }
    return null;
  }

  async status(): Promise<DispatchStatusResponse> {
    const [providers, vitals, active, recent, leases] = await Promise.all([
      this.quotas.listQuotas(),
      this.agents.listWorkerVitals(),
      this.assignments.listActive(),
      this.assignments.listRecent(DEFAULT_RECENT_LIMIT),
      this.forumLeases.listLeases(),
    ]);
    const vitalsByMachine = new Map(
      vitals.map((entry) => [entry.machineId, entry]),
    );
    const workers = buildWorkerSummaries({
      workers: this.workers,
      vitalsByMachine,
      probesByMachine: this.lastProbes,
      activeAssignments: active,
      forumLeases: leases,
      now: this.now(),
    });
    return {
      enabled: this.enabled,
      autoIntakeEnabled: this.autoIntakeEnabled,
      providers: [...providers],
      workers,
      activeAssignments: active.map((item) => toPublicAssignment(item)),
      recentAssignments: recent.map((item) => toPublicAssignment(item)),
    };
  }

  async forIssue(issueIdentifier: string): Promise<ForIssueDispatchResponse> {
    const [active, history] = await Promise.all([
      this.assignments.getActiveByIssue(issueIdentifier),
      this.assignments.listByIssue(issueIdentifier),
    ]);
    return {
      assignment: active === null ? null : toPublicAssignment(active),
      history: history.map((item) => toPublicAssignment(item)),
    };
  }

  async forIssues(
    issueIdentifiers: readonly string[],
  ): Promise<ForIssuesDispatchResponse> {
    const activeByIssue =
      await this.assignments.getActiveByIssues(issueIdentifiers);
    const byIssue: Record<string, AgentAssignmentRecord> = {};
    for (const [identifier, assignment] of Object.entries(activeByIssue)) {
      byIssue[identifier] = toPublicAssignment(assignment);
    }
    return { byIssue };
  }

  async enqueue(input: EnqueueDispatchInput): Promise<EnqueueDispatchResult> {
    const result = await this.assignments.enqueue(
      input,
      this.runtime.kind,
      this.now(),
    );
    return {
      assignment: toPublicAssignment(result.assignment),
      created: result.created,
    };
  }

  async cancel(input: CancelDispatchInput): Promise<CancelDispatchResult> {
    const target = await this.resolveTargetAssignment(input);
    if (target === null) return { cancelled: false, assignment: null };
    const cancelled = await this.assignments.cancel(
      target.id,
      input.reason ?? "cancelled",
      this.now(),
    );
    if (cancelled === null) {
      return { cancelled: false, assignment: toPublicAssignment(target) };
    }
    // A pr_ready run has finished; its session may be in use for something else.
    const stopError =
      target.status === "pr_ready" ? null : await this.stopSession(cancelled);
    if (stopError === null) {
      return { cancelled: true, assignment: toPublicAssignment(cancelled) };
    }
    const noted = await this.assignments.update(
      cancelled.id,
      {
        expectedStatus: "cancelled",
        lastError: `${cancelled.lastError ?? "cancelled"} (session ${cancelled.sessionRef ?? "unknown"} may still be running: ${stopError})`,
      },
      this.now(),
    );
    return {
      cancelled: true,
      assignment: toPublicAssignment(noted ?? cancelled),
    };
  }

  /** Returns why the session could not be stopped, or null when nothing is left running. */
  private async stopSession(
    assignment: StoredAssignment,
  ): Promise<string | null> {
    if (assignment.workerMachine === null || assignment.sessionRef === null) {
      return null;
    }
    const worker = this.findWorker(assignment.workerMachine);
    if (worker === undefined) {
      return `worker not configured: ${assignment.workerMachine}`;
    }
    const stopped = await this.runtime.stopRun({
      worker,
      sessionRef: assignment.sessionRef,
    });
    return stopped.ok ? null : (stopped.error ?? "stop failed");
  }

  async deliverGuidance(
    input: DeliverGuidanceRequest,
  ): Promise<DeliverGuidanceResponse> {
    const active = await this.assignments.getActiveByIssue(
      input.issueIdentifier,
    );
    if (
      active === null ||
      (active.status !== "running" && active.status !== "needs_human") ||
      active.workerMachine === null ||
      active.sessionRef === null
    ) {
      return {
        delivered: false,
        assignmentId: active?.id ?? null,
        status: active?.status ?? null,
        error: "No active running or waiting session for issue",
      };
    }
    const worker = this.findWorker(active.workerMachine);
    if (worker === undefined) {
      return {
        delivered: false,
        assignmentId: active.id,
        status: active.status,
        error: `Worker not configured: ${active.workerMachine}`,
      };
    }
    const result = await this.runtime.deliverGuidance({
      worker,
      sessionRef: active.sessionRef,
      issueIdentifier: active.issueIdentifier,
      author: input.author,
      body: input.body,
    });
    if (!result.delivered) {
      return {
        delivered: false,
        assignmentId: active.id,
        status: active.status,
        error: result.error ?? "Failed to deliver guidance",
      };
    }
    const updated =
      (await this.assignments.update(
        active.id,
        {
          expectedStatus: active.status,
          status: "running",
          questionSummary: null,
        },
        this.now(),
      )) ?? active;
    return {
      delivered: true,
      assignmentId: updated.id,
      status: updated.status,
      error: null,
    };
  }

  async takeOver(
    input: TakeOverDispatchInput,
  ): Promise<TakeOverDispatchResponse> {
    const target = await this.resolveTargetAssignment(input);
    if (
      target === null ||
      !isActiveAssignmentStatus(target.status) ||
      target.workerMachine === null ||
      target.sessionRef === null
    ) {
      return {
        ok: false,
        assignment: target === null ? null : toPublicAssignment(target),
        error: "No active worker session to take over",
      };
    }
    if (this.runtime.takeOver === undefined) {
      return {
        ok: false,
        assignment: toPublicAssignment(target),
        error: "Execution runtime does not support takeOver",
      };
    }
    const worker = this.findWorker(target.workerMachine);
    if (worker === undefined) {
      return {
        ok: false,
        assignment: toPublicAssignment(target),
        error: `Worker not configured: ${target.workerMachine}`,
      };
    }
    const result = await this.runtime.takeOver({
      worker,
      sessionRef: target.sessionRef,
    });
    return {
      ok: result.ok,
      assignment: toPublicAssignment(target),
      error: result.error,
    };
  }

  async tick(input: DispatchTickInput = {}): Promise<DispatchTickResult> {
    // Incidents need a commander whether or not the issue queue is enabled.
    this.incidentSweep.start();
    if (!this.enabled) {
      return {
        skipped: true,
        reason: "dispatcher_disabled",
        dispatched: [],
        reconciled: 0,
        errors: [],
      };
    }

    const now = this.now();
    const maxDispatches = input.maxDispatches ?? DEFAULT_MAX_DISPATCHES;
    const probes = await this.runtime.probeWorkers(this.workers);
    const probesByMachine = new Map<string, WorkerProbeResult>();
    for (const probe of probes) {
      probesByMachine.set(probe.workerId, probe);
      this.lastProbes.set(probe.workerId, probe);
    }

    const activeAssignments = await this.assignments.listActive();
    const reconciled = await reconcileRunningAssignments({
      activeAssignments,
      probesByMachine,
      assignments: this.assignments,
      agents: this.agents,
      now,
    });

    const queued = activeAssignments
      .filter((assignment) => assignment.status === "queued")
      .toSorted((left, right) => left.createdAt.localeCompare(right.createdAt));

    if (queued.length === 0) {
      return {
        skipped: false,
        reason: null,
        dispatched: [],
        reconciled,
        errors: [],
      };
    }

    const [quotas, vitals, forumLeases] = await Promise.all([
      this.quotas.listQuotas(),
      this.agents.listWorkerVitals(),
      this.forumLeases.listLeases(),
    ]);

    const { dispatched, errors } = await dispatchQueuedAssignments({
      queued,
      maxDispatches,
      quotas,
      vitals,
      forumLeases,
      workers: this.workers,
      probesByMachine,
      activeAssignments,
      assignments: this.assignments,
      agents: this.agents,
      runtime: this.runtime,
      now,
    });

    return {
      skipped: false,
      reason: null,
      dispatched,
      reconciled,
      errors,
    };
  }
}
