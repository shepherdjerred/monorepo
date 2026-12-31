import { constantTimeEqual } from "@shepherdjerred/console-server";

/** True when `presented` matches a stored site write token. */
export function presentedWriteTokenAccepted(
  storedTokens: readonly string[],
  presented: string,
): boolean {
  if (presented.trim().length === 0) return false;
  return storedTokens.some((stored) => constantTimeEqual(stored, presented));
}
