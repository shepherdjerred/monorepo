import {
  groupViolationsByImpact,
  type AxeAuditResult,
  type AxeImpact,
  type AxeThresholdEvaluation,
} from "#lib/audit/axe.ts";
import type { BuiltSiteHealthResult } from "#lib/audit/built-site-health.ts";
import type {
  LocalLighthouseResult,
  MinScoreEvaluation,
} from "#lib/perf/local-lighthouse.ts";
import { PSI_CATEGORIES } from "@shepherdjerred/ops-clients/web-insights/psi.ts";
import type { SeoAuditResult } from "#lib/seo/audit.ts";

export type AuditBatteryResult = {
  readonly target: string;
  readonly resolvedOrigin: string;
  readonly mode: "live-url" | "preview" | "dev";
  readonly passed: boolean;
  readonly failures: string[];
  readonly axe: {
    readonly result: AxeAuditResult;
    readonly evaluation: AxeThresholdEvaluation;
  } | null;
  readonly lighthouse: {
    readonly runs: LocalLighthouseResult[];
    readonly evaluations: {
      readonly preset: string;
      readonly evaluation: MinScoreEvaluation;
    }[];
  } | null;
  readonly seo: SeoAuditResult | null;
  readonly siteHealth: BuiltSiteHealthResult | null;
};

const IMPACT_ORDER: readonly AxeImpact[] = [
  "critical",
  "serious",
  "moderate",
  "minor",
];

function formatAxeLines(axe: NonNullable<AuditBatteryResult["axe"]>): string[] {
  const c = axe.result.countsByImpact;
  const status = axe.evaluation.passed ? "PASS" : "FAIL";
  const lines = [
    `## Accessibility (axe-core WCAG 2.2 AA) — ${status}`,
    `- Checks run: ${String(axe.result.checksRun)} (${String(axe.result.urls.length)} route(s), viewports: ${axe.result.viewports.join("/")}, themes: ${axe.result.colorSchemes.join("/")})`,
    `- Violations: critical=${String(c.critical)}, serious=${String(c.serious)}, moderate=${String(c.moderate)}, minor=${String(c.minor)} (fail-on: ${axe.evaluation.failOn})`,
  ];

  if (axe.result.violations.length > 0) {
    const grouped = groupViolationsByImpact(axe.result.violations);
    for (const impact of IMPACT_ORDER) {
      const list = grouped[impact];
      if (list.length === 0) {
        continue;
      }
      lines.push("", `### ${impact.toUpperCase()} (${String(list.length)})`);
      for (const v of list.slice(0, 10)) {
        const sel = v.selectors[0] ?? "(no selector)";
        lines.push(
          `- \`${v.id}\` (${v.viewport}/${v.colorScheme}, ${String(v.nodeCount)} node(s)): ${v.help} — \`${sel}\` (${v.helpUrl})`,
        );
      }
    }
  }
  return lines;
}

function formatLighthouseLines(
  lighthouse: NonNullable<AuditBatteryResult["lighthouse"]>,
): string[] {
  const allPassed = lighthouse.evaluations.every((e) => e.evaluation.passed);
  const lines = [
    `## Lighthouse — ${allPassed ? "PASS" : "FAIL"}`,
    "| Preset | Perf | A11y | Best Practices | SEO | LCP | CLS | TBT |",
    "| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |",
  ];
  for (const run of lighthouse.runs) {
    const scores = PSI_CATEGORIES.map((cat) =>
      run.scores[cat] === undefined ? "n/a" : String(run.scores[cat]),
    );
    const lcp = run.metrics.lcp?.displayValue ?? "n/a";
    const cls = run.metrics.cls?.displayValue ?? "n/a";
    const tbt = run.metrics.tbt?.displayValue ?? "n/a";
    lines.push(
      `| ${run.strategy} | ${scores[0] ?? "n/a"} | ${scores[1] ?? "n/a"} | ${scores[2] ?? "n/a"} | ${scores[3] ?? "n/a"} | ${lcp} | ${cls} | ${tbt} |`,
    );
  }
  for (const item of lighthouse.evaluations) {
    if (!item.evaluation.passed) {
      for (const fail of item.evaluation.failures) {
        lines.push(
          `- Threshold failure (${item.preset}): ${fail.category}=${String(fail.actual ?? "n/a")} < ${String(fail.required)}`,
        );
      }
    }
  }
  return lines;
}

function formatSeoLines(seo: SeoAuditResult): string[] {
  const status = seo.summary.errors === 0 ? "PASS" : "FAIL";
  const lines = [
    `## Technical SEO, AI-Readiness & Links — ${status}`,
    `- Pages audited: ${String(seo.urlsAudited)} (discovered: ${String(seo.urlsDiscovered)}) | Issues: ${String(seo.summary.errors)} error(s), ${String(seo.summary.warnings)} warning(s)`,
    `- AI robots policy: search blocked=${seo.robots.aiPolicy.searchBlocked.join(",") || "none"}, ai-search blocked=${seo.robots.aiPolicy.aiSearchBlocked.join(",") || "none"}, ai-training blocked=${seo.robots.aiPolicy.aiTrainingBlocked.join(",") || "none"}`,
    `- \`/llms.txt\`: ${seo.llms.found ? `found (${String(seo.llms.linksChecked)} links checked, ${String(seo.llms.linksBroken)} broken)` : "not present"} | OG broken: ${String(seo.ogImagesBroken)} | JSON-LD images broken: ${String(seo.jsonLdImagesBroken)} | Internal links broken: ${String(seo.internalLinksBroken)} (${String(seo.internalLinkRedirectChains)} redirect chains)`,
  ];
  const allIssues = [
    ...seo.siteIssues,
    ...seo.pages.flatMap((page) => page.issues),
  ].sort((a, b) =>
    a.severity === b.severity ? 0 : a.severity === "error" ? -1 : 1,
  );
  for (const issue of allIssues.slice(0, 10)) {
    const location = issue.url === undefined ? "" : ` (${issue.url})`;
    lines.push(
      `- [${issue.severity.toUpperCase()}] \`${issue.code}\`${location}: ${issue.message}`,
    );
  }
  return lines;
}

function formatSiteHealthLines(health: BuiltSiteHealthResult): string[] {
  if (!health.applicable) {
    return [
      "## Built Site Health — SKIPPED",
      "- Package does not have `validateDist: true` in site-health-policy.ts",
    ];
  }
  const lines = [
    `## Built Site Health (${health.hostname ?? "unknown"}) — ${health.passed ? "PASS" : "FAIL"}`,
    `- Dist dir: \`${health.distDir ?? "n/a"}\` | Errors: ${String(health.errors.length)}`,
  ];
  for (const error of health.errors) {
    lines.push(`- ${error}`);
  }
  return lines;
}

/** Format the unified local audit battery result as Markdown. */
export function formatAuditBatteryReport(result: AuditBatteryResult): string {
  const lines: string[] = [
    `# Local Site Audit: ${result.target} (${result.mode}) — ${result.passed ? "PASS" : "FAIL"}`,
    `Origin: ${result.resolvedOrigin}`,
  ];

  if (result.axe !== null) {
    lines.push("", ...formatAxeLines(result.axe));
  }
  if (result.lighthouse !== null) {
    lines.push("", ...formatLighthouseLines(result.lighthouse));
  }
  if (result.seo !== null) {
    lines.push("", ...formatSeoLines(result.seo));
  }
  if (result.siteHealth !== null) {
    lines.push("", ...formatSiteHealthLines(result.siteHealth));
  }

  if (result.failures.length > 0) {
    lines.push("", "## Failures");
    for (const failure of result.failures) {
      lines.push(`- ${failure}`);
    }
  }

  return lines.join("\n");
}
