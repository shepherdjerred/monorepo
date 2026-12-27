import {
  reportRepeatingFailure,
  type ReportRepeatingFailure,
} from "@shepherdjerred/console-server";
import type {
  ExecutionRuntime,
  IncidentSweepReport,
  RuntimeWorkerConfig,
} from "#domain/execution-runtime.ts";

/** The dispatch tick's period; each tick starts the search on the next worker. */
const ROTATION_MS = 120_000;

export type IncidentSweepMetrics = {
  /** Null until a sweep succeeds. */
  readonly oldestUnownedSeconds: number | null;
  /** Process start until the first success, so a sweep that never works goes stale. */
  readonly lastSuccessAt: Date;
};

/**
 * Runs `toolkit incident sweep` on one reachable worker, for the incidents no
 * agent is waiting on. It runs beside the tick rather than inside it: a spawn
 * takes longer than the tick request may.
 */
export class IncidentSweepDriver {
  private running: Promise<void> | null = null;
  private oldestUnownedSeconds: number | null = null;
  private lastSuccessAt: Date;

  constructor(
    private readonly runtime: ExecutionRuntime,
    private readonly workers: readonly RuntimeWorkerConfig[],
    private readonly now: () => Date,
    private readonly reportFailure: ReportRepeatingFailure = reportRepeatingFailure,
  ) {
    this.lastSuccessAt = now();
  }

  private get enabled(): boolean {
    return this.runtime.sweepIncidents !== undefined && this.workers.length > 0;
  }

  /** Starts a sweep unless one is still running. */
  start(): void {
    if (!this.enabled || this.running !== null) return;
    this.running = this.sweepOnce();
  }

  /** Resolves when the running sweep, if any, has finished. */
  async settled(): Promise<void> {
    await this.running;
  }

  metrics(): IncidentSweepMetrics | null {
    return this.enabled
      ? {
          oldestUnownedSeconds: this.oldestUnownedSeconds,
          lastSuccessAt: this.lastSuccessAt,
        }
      : null;
  }

  private async sweepOnce(): Promise<void> {
    try {
      const report = await this.sweepSomeWorker();
      if (report === null) return;
      this.oldestUnownedSeconds = report.oldestUnownedSeconds;
      this.lastSuccessAt = this.now();
    } catch (error) {
      this.reportFailure("incident_sweep_failed", error, {
        operation: "incident-sweep",
        service: "agents",
      });
    } finally {
      this.running = null;
    }
  }

  private async sweepSomeWorker(): Promise<IncidentSweepReport | null> {
    // Probing also registers the workers with this pod's Herdr core.
    const probes = await this.runtime.probeWorkers(this.workers);
    const reachable = new Set(
      probes.filter((probe) => probe.reachable).map((probe) => probe.workerId),
    );
    const start =
      Math.floor(this.now().getTime() / ROTATION_MS) % this.workers.length;
    const ordered = [
      ...this.workers.slice(start),
      ...this.workers.slice(0, start),
    ].filter((worker) => reachable.has(worker.id));
    for (const worker of ordered) {
      const outcome = await this.runtime.sweepIncidents?.(worker);
      if (outcome === undefined) return null;
      if (outcome.ok) {
        const { spawned, spawnFailed } = outcome.report;
        if (spawned.length + spawnFailed.length > 0) {
          console.warn(
            `[agents] incident sweep on ${worker.id}: ${JSON.stringify(outcome.report)}`,
          );
        }
        return outcome.report;
      }
      this.reportFailure(
        "incident_sweep_worker_failed",
        new Error(outcome.error),
        {
          operation: "incident-sweep-worker",
          service: "agents",
          worker: worker.id,
        },
      );
    }
    // Each worker that was tried has already reported its own failure.
    if (ordered.length === 0) {
      this.reportFailure(
        "incident_sweep_unavailable",
        new Error("No worker is reachable for the incident sweep"),
        { operation: "incident-sweep-unreachable", service: "agents" },
      );
    }
    return null;
  }
}
