/**
 * Variables in which a signed manual request names the verified main commit it
 * was selected for. Woodpecker starts a manual pipeline at main's tip; while
 * that commit is still the verified one, the extension checks it out in the
 * tip's place (`requestedSourcePipeline`).
 */
export const MAINTENANCE_SOURCE_VARIABLE = "CI_MAINTENANCE_SOURCE";
export const EXTENDED_SOURCE_VARIABLE = "CI_EXTENDED_SOURCE";

/**
 * The emitted checkout commit must be one Woodpecker or the signed request
 * named: `CI_COMMIT_SHA` as Woodpecker set it for the clone container, or a
 * declared request source. Anything else would build one commit while the
 * pipeline reports another, so the clone fails instead.
 */
export function assertDeclaredCheckout(
  commit: string,
  environment: Readonly<Record<string, string | undefined>>,
): void {
  const started = environment["CI_COMMIT_SHA"];
  if (started === undefined || started === "")
    throw new Error("Checkout requires Woodpecker's CI_COMMIT_SHA");
  if (commit === started) return;
  const declared = [MAINTENANCE_SOURCE_VARIABLE, EXTENDED_SOURCE_VARIABLE].find(
    (name) => environment[name] === commit,
  );
  if (declared === undefined)
    throw new Error(
      `Checkout commit ${commit} is neither CI_COMMIT_SHA ${started} nor a declared request source`,
    );
}
