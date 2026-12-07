import { timingSafeEqual } from "node:crypto";

function safeTokenEquals(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.byteLength === rightBytes.byteLength &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

/** True when `presented` matches a stored site write token. */
export function presentedWriteTokenAccepted(
  storedTokens: readonly string[],
  presented: string,
): boolean {
  if (presented.trim().length === 0) return false;
  return storedTokens.some((stored) => safeTokenEquals(stored, presented));
}
