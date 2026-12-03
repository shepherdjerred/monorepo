import { z } from "zod";

const TrpcErrorSchema = z.object({ data: z.object({ code: z.string() }) });

export type CompareFailure = "not_found" | "same_person" | "unavailable";

/**
 * What a failed read means for the page. A player outside the viewer's
 * servers is "not found", exactly as on the player page; two rows of one
 * person are not a comparison. Anything else is worth a retry.
 */
export function compareFailure(error: unknown): CompareFailure {
  const parsed = TrpcErrorSchema.safeParse(error);
  if (!parsed.success) return "unavailable";
  const { code } = parsed.data.data;
  if (code === "NOT_FOUND") return "not_found";
  return code === "BAD_REQUEST" ? "same_person" : "unavailable";
}
