export const REFRESH_CI_IMAGES = [
  "ci-base",
  "ci-playwright",
  "ci-image-refresh-verifier",
] as const;

export function assertRefreshPinPresence(
  name: string,
  hasState: boolean,
  hasDigest: boolean,
) {
  if (
    hasState !== hasDigest ||
    (!hasState && name !== "ci-image-refresh-verifier")
  )
    throw new Error(`${name}: incomplete or missing committed image pin`);
}
