/**
 * The instant "recent" fixtures are dated from. Pages say "2 hours ago" and
 * "6 minutes in" against the browser's clock, so a full audit that runs for
 * hours would drift past every hour boundary the goldens were taken at. A
 * runner that pins the browser to this same instant
 * (`SCOUT_DESIGN_AUDIT_NOW`) renders identical text on every run; unset, the
 * seed is dated from the moment it runs.
 */
export function designAuditSeedNow(
  environment: Readonly<Record<string, string | undefined>>,
): Date {
  const pinned = environment["SCOUT_DESIGN_AUDIT_NOW"];
  if (pinned === undefined || pinned === "") return new Date();
  const instant = new Date(pinned);
  if (Number.isNaN(instant.getTime())) {
    throw new TypeError(
      `SCOUT_DESIGN_AUDIT_NOW must be an ISO-8601 instant, received ${pinned}`,
    );
  }
  return instant;
}
