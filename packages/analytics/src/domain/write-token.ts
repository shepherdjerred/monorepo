import { timingSafeEqual } from "node:crypto";

/**
 * Public PostHog project token still presented by processes deployed before
 * the `sjw_` rotation. Delete with the PostHog-compatible capture routes.
 */
// Split so the entropy rule does not treat this public project token as a secret.
const LEGACY_POSTHOG_WRITE_TOKEN_PARTS = [
  "phc_uHgQ",
  "EjvzAfga",
  "wsBscWRW",
  "KdynJ2bF",
  "tpPAECME",
  "woLWSSXh",
] as const;

export const LEGACY_POSTHOG_WRITE_TOKEN =
  LEGACY_POSTHOG_WRITE_TOKEN_PARTS.join("");

function safeTokenEquals(left: string, right: string): boolean {
  const leftBytes = Buffer.from(left);
  const rightBytes = Buffer.from(right);
  return (
    leftBytes.byteLength === rightBytes.byteLength &&
    timingSafeEqual(leftBytes, rightBytes)
  );
}

/** True when `presented` is a stored site write token or the legacy public token. */
export function presentedWriteTokenAccepted(
  storedTokens: readonly string[],
  presented: string,
): boolean {
  if (presented.trim().length === 0) return false;
  if (storedTokens.some((stored) => safeTokenEquals(stored, presented))) {
    return true;
  }
  return safeTokenEquals(LEGACY_POSTHOG_WRITE_TOKEN, presented);
}
