import { z } from "zod";

/**
 * For a change that got no answer, or one that cannot be read. The gateway may
 * have made it, so trying again is only safe after a look.
 */
export const UNCONFIRMED_WRITE =
  "The LLM Gateway did not confirm this change, so it may have been made. Check the list before you try again.";

/** Hub reports a plain message; the gateway's own refusals carry a code too. */
export const ApiErrorBodySchema = z.object({
  error: z.union([
    z.string(),
    z.object({ message: z.string() }).transform((error) => error.message),
  ]),
});

export class LlmApiError extends Error {
  constructor(
    readonly status: number,
    message: string,
    /** Whole seconds, when the answer named a time to wait. */
    readonly retryAfter: number | null = null,
  ) {
    super(message);
    this.name = "LlmApiError";
  }
}

/** The change may have been made, though no usable answer came back. */
export class UnconfirmedWriteError extends LlmApiError {
  constructor(status: number, cause?: unknown) {
    super(status, UNCONFIRMED_WRITE);
    this.name = "UnconfirmedWriteError";
    this.cause = cause;
  }
}
