import { z } from "zod";
import { accessRefusalIn } from "#src/lib/query/access-refusal.ts";

const HttpStatusErrorSchema = z.object({
  data: z.object({ httpStatus: z.number() }),
});

/**
 * Whether the server answered, so asking again on its own cannot help: any
 * client error (4xx), or a typed access refusal, which a page says at once.
 * Servers that cannot be reached are not an answer: they may be back shortly.
 */
function isAnswer(error: unknown): boolean {
  const refusal = accessRefusalIn(error);
  if (refusal !== null) return refusal !== "servers_unavailable";
  const parsed = HttpStatusErrorSchema.safeParse(error);
  return parsed.success && parsed.data.data.httpStatus < 500;
}

/**
 * The retry rule for a read: up to `limit` more tries, and none once the
 * server has answered. A query that wants a different count passes one here,
 * because a bare number would retry refusals too.
 */
export function retryRead(limit: number) {
  return (failureCount: number, error: unknown): boolean =>
    !isAnswer(error) && failureCount < limit;
}

/** How a navigation section's status is read. */
export const STATUS_READ = { retry: retryRead(2) };
