import { z } from "zod";

const TrpcErrorSchema = z.object({ data: z.object({ code: z.string() }) });
const GONE_CODES: ReadonlySet<string> = new Set(["NOT_FOUND", "FORBIDDEN"]);

/**
 * Whether the server answered that this server is not the viewer's to read:
 * outside their scope, or without the rollout. Asking again cannot change it.
 */
export function isServerGone(error: unknown): boolean {
  const parsed = TrpcErrorSchema.safeParse(error);
  return parsed.success && GONE_CODES.has(parsed.data.data.code);
}
