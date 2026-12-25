export const REFRESH_CI_IMAGES = ["ci-base", "ci-playwright"] as const;

export function assertRefreshPinPresence(
  name: string,
  hasState: boolean,
  hasDigest: boolean,
) {
  if (!hasState || !hasDigest)
    throw new Error(`${name}: incomplete or missing committed image pin`);
}
