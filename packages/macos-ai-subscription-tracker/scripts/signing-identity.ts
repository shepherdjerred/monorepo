/** Choose the same signing identity for the app and its collector. */
export function selectSigningIdentity(
  configured: string | undefined,
  identityList: string,
): string {
  if (configured !== undefined) {
    if (configured.trim().length === 0) {
      throw new Error("QUOTABAR_CODESIGN_IDENTITY cannot be empty.");
    }
    return configured;
  }

  const identities = identityList.split("\n").flatMap((line) => {
    const match =
      /^\s*\d+\)\s+([0-9A-F]{40})\s+\"Developer ID Application:/.exec(line);
    return match?.[1] === undefined ? [] : [match[1]];
  });
  if (identities.length > 1) {
    throw new Error(
      "Multiple Developer ID Application identities are installed; set QUOTABAR_CODESIGN_IDENTITY to the intended identity hash.",
    );
  }
  return identities[0] ?? "-";
}

export function signingIdentity(): string {
  const configured = Bun.env.QUOTABAR_CODESIGN_IDENTITY;
  if (configured !== undefined) return selectSigningIdentity(configured, "");
  const result = Bun.spawnSync(
    ["security", "find-identity", "-v", "-p", "codesigning"],
    {
      stdout: "pipe",
      stderr: "inherit",
      windowsHide: true,
    },
  );
  if (result.exitCode !== 0)
    throw new Error("Could not list code signing identities.");
  return selectSigningIdentity(undefined, result.stdout.toString());
}

export function requireDeveloperId(identity: string): string {
  if (identity === "-") {
    throw new Error(
      "A Developer ID Application signing identity is required to install the collector with stable Keychain access.",
    );
  }
  return identity;
}

export function isDeveloperIdSignature(details: string): boolean {
  return details
    .split("\n")
    .some((line) => line.startsWith("Authority=Developer ID Application:"));
}
