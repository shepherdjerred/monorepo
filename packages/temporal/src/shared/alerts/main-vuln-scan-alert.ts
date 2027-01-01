import type { AlertmanagerAlert } from "#lib/alertmanager.ts";

const GENERATOR_URL = "https://github.com/shepherdjerred/monorepo";

/**
 * How long a critical-vulnerability alert stays firing without being re-fired.
 * The scan runs daily, so 36 hours keeps the alert alive across one full
 * cadence plus slack until the next run either re-fires or explicitly resolves
 * it. Mirrors LLM_CATALOG_WITHHELD_ALERT_TTL_MS.
 */
export const MAIN_VULN_SCAN_ALERT_TTL_MS = 36 * 60 * 60 * 1000;

export type MainVulnScanAlertInput = {
  /** Number of CRITICAL-severity vulnerabilities this run found. */
  criticalCount: number;
  coverageIncomplete?: boolean;
  /** Commit of main that was scanned. */
  repoSha: string;
};

/**
 * Pure fire/resolve builder for the daily scan's Alertmanager occurrence.
 *
 * Every run publishes exactly one occurrence under a fixed label set:
 * firing (endsAt = now + TTL) while at least one active (non-suppressed)
 * CRITICAL observation is present or inventory coverage is incomplete.
 * Complete scans with no active critical observations resolve the alert.
 */
export function buildMainVulnScanAlert(
  input: MainVulnScanAlertInput,
  now: Date,
): AlertmanagerAlert {
  const firing = input.criticalCount > 0 || input.coverageIncomplete === true;
  const shortSha = input.repoSha.slice(0, 12);
  const summary =
    input.coverageIncomplete === true
      ? `Incomplete vulnerability scan on main@${shortSha}. ${String(input.criticalCount)} confirmed CRITICAL observations.`
      : firing
        ? `main vulnerability scan: ${String(input.criticalCount)} CRITICAL finding(s) on main@${shortSha}`
        : `main vulnerability scan: no CRITICAL findings on main@${shortSha} — earlier finding is resolved`;
  const description =
    input.coverageIncomplete === true
      ? "Image inventory or scanning failed for one or more targets. Prior risks remain unverified. See Hub Reports."
      : firing
        ? [
            `The daily Trivy scan of main@${shortSha} found ${String(input.criticalCount)} CRITICAL`,
            "observations. See Hub Reports for evidence and Security for curated findings.",
          ].join("\n")
        : `The daily Trivy scan of main@${shortSha} found no CRITICAL vulnerabilities.`;
  return {
    labels: {
      alertname: "MainVulnScanCritical",
      severity: "critical",
      component: "main-vuln-scan",
    },
    // `message` mirrors `description` — the Alerts template reads either
    // depending on the alert source (see xcode-cloud-webhook.ts).
    annotations: { summary, description, message: description },
    startsAt: now.toISOString(),
    endsAt: new Date(
      now.getTime() + (firing ? MAIN_VULN_SCAN_ALERT_TTL_MS : 0),
    ).toISOString(),
    generatorURL: GENERATOR_URL,
  };
}
