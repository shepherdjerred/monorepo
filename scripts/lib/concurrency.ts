import { z } from "zod";

/**
 * Bounded-concurrency helpers for repository scripts.
 *
 * Unbounded `Promise.all(files.map(...))` over thousands of tracked files
 * opens every file descriptor at once, hitting Windows handle/EMFILE limits
 * and spiking memory.
 */

/**
 * Map `fn` over `items` with at most `limit` invocations in flight at once,
 * preserving input order in the returned array.
 */
export async function mapWithConcurrency<T, R>(
  items: readonly T[],
  limit: number,
  fn: (item: T, index: number) => Promise<R>,
): Promise<R[]> {
  if (!Number.isInteger(limit) || limit < 1) {
    throw new RangeError(
      `concurrency limit must be a positive integer, got ${String(limit)}`,
    );
  }
  if (items.length === 0) {
    return [];
  }

  const slots: ({ value: R } | undefined)[] = Array.from({
    length: items.length,
  });
  const iterator = items.entries();
  const workerCount = Math.min(limit, items.length);

  async function worker(): Promise<void> {
    for (const [index, item] of iterator) {
      slots[index] = { value: await fn(item, index) };
    }
  }

  await Promise.all(Array.from({ length: workerCount }, () => worker()));
  return slots.map((slot) => {
    if (slot === undefined) {
      throw new Error("mapWithConcurrency: missing result slot");
    }
    return slot.value;
  });
}

const EnoentErrorSchema = z.object({ code: z.literal("ENOENT") });

function isEnoentError(error: unknown): boolean {
  return EnoentErrorSchema.safeParse(error).success;
}

/**
 * Read a UTF-8 file in a single pass, returning `undefined` when it no longer
 * exists on disk (for example, tracked by Git but deleted in the worktree).
 */
export async function readTextIfExists(
  filePath: string,
): Promise<string | undefined> {
  try {
    return await Bun.file(filePath).text();
  } catch (error) {
    if (isEnoentError(error)) {
      return undefined;
    }
    throw error;
  }
}
