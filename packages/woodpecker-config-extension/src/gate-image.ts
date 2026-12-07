/**
 * Policy image verification. Permits only this repository's Docker Hub policy
 * image pinned by immutable digest.
 */
export function requireGateImage(value: string): string {
  if (
    !/^docker\.io\/shepherdjerred\/woodpecker-config-extension(?::[^@\s]+)?@sha256:[a-f\d]{64}$/u.test(
      value,
    )
  ) {
    throw new Error(
      "CI_GATE_IMAGE must pin the deployed policy image by digest",
    );
  }
  return value;
}
