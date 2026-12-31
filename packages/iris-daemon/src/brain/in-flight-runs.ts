import type { RunHandle } from "#src/brain/runner-helpers.ts";
import { DAEMON_RESTARTED } from "#src/brain/turn-step.ts";

/** Every unfinished run, including ones a newer run has replaced. */
export class InFlightRuns {
  private readonly tasks = new Set<Promise<void>>();

  async track(task: Promise<void>): Promise<void> {
    this.tasks.add(task);
    try {
      await task;
    } finally {
      this.tasks.delete(task);
    }
  }

  async stop(active: Iterable<RunHandle>): Promise<void> {
    for (const run of active) run.controller.abort(DAEMON_RESTARTED);
    await Promise.allSettled(this.tasks);
  }
}
