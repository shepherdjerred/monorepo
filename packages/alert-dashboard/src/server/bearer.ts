import { reportRejectedMachine } from "@shepherdjerred/bugsink-config/server";
import { constantTimeEqual } from "@shepherdjerred/console-server";

/**
 * Constant-time check of an `Authorization: Bearer <token>` header, for routes
 * only our own machines call. A refusal is reported under `operation`.
 */
export function hasBearer(
  authorization: string | undefined,
  token: string,
  operation: string,
): boolean {
  const accepted =
    authorization !== undefined &&
    constantTimeEqual(authorization, `Bearer ${token}`);
  if (!accepted) reportRejectedMachine({ operation, service: "hub" });
  return accepted;
}
