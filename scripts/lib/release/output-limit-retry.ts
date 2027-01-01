/** Codex's message for a turn the model ran away with until its own ceiling. */
const OUTPUT_LIMIT_MESSAGE =
  "Incomplete response returned, reason: max_output_tokens";

/**
 * Run an agent, resetting its workspace and starting over once when it hit its
 * output limit. A second one, and every other failure, propagates.
 *
 * Only for agents that are safe to start over.
 */
export async function retryOnceAfterOutputLimit<T>(
  runAgent: () => Promise<T>,
  reset: () => Promise<unknown>,
): Promise<T> {
  try {
    return await runAgent();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== OUTPUT_LIMIT_MESSAGE) {
      throw error;
    }
    console.warn("The agent hit its output limit; starting over once.");
    await reset();
    return await runAgent();
  }
}
