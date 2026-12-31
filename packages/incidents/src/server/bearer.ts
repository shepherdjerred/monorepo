import { constantTimeEqual } from "@shepherdjerred/console-server";

/**
 * Constant-time check of an `Authorization: Bearer <token>` header. Both sides
 * are hashed first so the comparison runs over equal-length digests and leaks
 * neither the token's length nor its prefix.
 */
export function hasBearer(
  authorization: string | undefined,
  token: string,
): boolean {
  if (authorization === undefined) return false;
  return constantTimeEqual(authorization, `Bearer ${token}`);
}
