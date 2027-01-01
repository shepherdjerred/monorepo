/** Codex's message for a turn the model ran away with until its own ceiling. */
const OUTPUT_LIMIT_MESSAGE =
  "Incomplete response returned, reason: max_output_tokens";

/**
 * Retry only a self-contained attempt that checks for prior publication and
 * creates a fresh workspace. A second stop and every other failure propagate.
 */
export async function retryOnceAfterOutputLimit<T>(
  runAgent: () => Promise<T>,
): Promise<T> {
  try {
    return await runAgent();
  } catch (error) {
    if (!(error instanceof Error) || error.message !== OUTPUT_LIMIT_MESSAGE) {
      throw error;
    }
    console.warn("The agent hit its output limit; starting over once.");
    return await runAgent();
  }
}
