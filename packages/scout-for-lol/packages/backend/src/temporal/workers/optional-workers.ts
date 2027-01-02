import * as Sentry from "@sentry/bun";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("temporal-optional-worker");

/**
 * Every other worker of a process shares one fate: when one can't start or
 * stops, the supervisor rebuilds them all. That is right for work a member
 * waits for. An optional worker must not take those down with it, so its
 * failure is reported and it stays away until the next connection.
 */
function report(message: string, taskQueue: string, error: unknown): void {
  logger.error(message, error, { taskQueue });
  Sentry.captureException(error, {
    tags: { source: "temporal-optional-worker" },
    extra: { taskQueue },
  });
}

/** Adds the worker, or nothing when it can't be created. */
export async function addOptionalWorker<T>(
  workers: T[],
  taskQueue: string,
  create: () => Promise<T>,
): Promise<void> {
  try {
    workers.push(await create());
  } catch (error: unknown) {
    report("An optional Temporal worker couldn't start", taskQueue, error);
  }
}

/** Settles when the worker has stopped, for whatever reason. Never rejects. */
export async function runOptionalWorker(worker: {
  run: () => Promise<void>;
  options: { taskQueue: string };
}): Promise<void> {
  try {
    await worker.run();
  } catch (error: unknown) {
    report(
      "An optional Temporal worker stopped",
      worker.options.taskQueue,
      error,
    );
  }
}
