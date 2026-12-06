import { resolvePackage } from "#lib/screenshot/catalog.ts";
import {
  ensureDevServer,
  type DevServerHandle,
  type EnsureDevServerOptions,
} from "#lib/screenshot/dev-server.ts";
import { attachSignalCleanups } from "#lib/screenshot/lifecycle.ts";
import type { PackageEntry } from "#lib/screenshot/types.ts";
import {
  CWV_METRIC_KEYS,
  queryCruxHistory,
  queryCruxRecord,
  type CruxFormFactor,
  type CruxHistoryResult,
  type CruxRecordResult,
} from "@shepherdjerred/ops-clients/web-insights/crux.ts";
import {
  evaluateMinScores,
  runLocalLighthouse,
  type LocalLighthouseResult,
  type MinScoreEvaluation,
  type MinScoreThresholds,
  type RunLocalLighthouseOptions,
} from "#lib/perf/local-lighthouse.ts";
import {
  PSI_CATEGORIES,
  runPageSpeedInsights,
  type AuditOpportunity,
  type LighthouseReportSummary,
  type PsiCategory,
  type PsiResult,
  type PsiStrategy,
} from "@shepherdjerred/ops-clients/web-insights/psi.ts";

export type PerfCommandDeps = {
  fetchImpl?: typeof fetch | undefined;
  ensureDevServerImpl?:
    | ((
        entry: PackageEntry,
        options?: EnsureDevServerOptions,
      ) => Promise<DevServerHandle>)
    | undefined;
  runLocalLighthouseImpl?:
    | ((options: RunLocalLighthouseOptions) => Promise<LocalLighthouseResult>)
    | undefined;
};

export type PerfPsiCommandOptions = {
  url: string;
  apiKey: string;
  strategy: PsiStrategy;
  categories: readonly PsiCategory[];
  json: boolean;
};

export type PerfCwvCommandOptions = {
  target: string;
  apiKey: string;
  originMode: boolean;
  formFactor?: CruxFormFactor | undefined;
  fallbackOrigin: boolean;
  json: boolean;
};

export type PerfHistoryCommandOptions = PerfCwvCommandOptions & {
  weeks: number;
};

export type PerfLocalCommandOptions = {
  target: string;
  route?: string | undefined;
  preset: PsiStrategy;
  dev: boolean;
  categories?: readonly PsiCategory[] | undefined;
  htmlOutPath?: string | undefined;
  minScores?: MinScoreThresholds | undefined;
  json: boolean;
};

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

function formatOpportunityLine(opp: AuditOpportunity): string {
  const savings: string[] = [];
  if (opp.savingsMs !== null) savings.push(`${String(opp.savingsMs)}ms`);
  if (opp.savingsBytes !== null) {
    savings.push(`${String(Math.round(opp.savingsBytes / 1024))}KiB`);
  }
  const extra =
    savings.length > 0
      ? ` (${savings.join(", ")})`
      : opp.displayValue === null
        ? ""
        : ` (${opp.displayValue})`;
  return `  - [${opp.id}] ${opp.title}${extra}`;
}

function formatLighthouseSummary(
  title: string,
  summary: LighthouseReportSummary,
): string {
  const lines: string[] = [
    `${title} (${summary.strategy}): ${summary.finalUrl}`,
    "",
    "Category scores:",
  ];
  for (const cat of PSI_CATEGORIES) {
    const score = summary.scores[cat];
    if (score !== undefined) {
      lines.push(`  ${cat.padEnd(16)} ${String(score)}/100`);
    }
  }
  lines.push("", "Lab metrics:");
  const metricEntries = [
    ["FCP", summary.metrics.fcp],
    ["LCP", summary.metrics.lcp],
    ["TBT", summary.metrics.tbt],
    ["CLS", summary.metrics.cls],
    ["SI", summary.metrics.si],
  ] as const;
  for (const [label, metric] of metricEntries) {
    if (metric === null) continue;
    const numericFallback =
      metric.numericValue === null ? "n/a" : String(metric.numericValue);
    lines.push(
      `  ${label.padEnd(6)} ${metric.displayValue ?? numericFallback}`,
    );
  }
  if (summary.opportunities.length > 0) {
    lines.push("", "Top opportunities / failing audits:");
    for (const opp of summary.opportunities) {
      lines.push(formatOpportunityLine(opp));
    }
  }
  return lines.join("\n");
}

function formatCruxRecord(result: CruxRecordResult): string {
  if (!result.found) {
    const suffix = result.usedOriginFallback
      ? ` (origin fallback ${result.fallbackOrigin ?? ""} also had insufficient data)`
      : "";
    return `CrUX CWV: No data for ${result.requestedTarget}${suffix}\n  ${result.message}`;
  }
  const fallbackNote = result.usedOriginFallback ? " [origin fallback]" : "";
  const period =
    result.collectionPeriod === null
      ? ""
      : ` (${result.collectionPeriod.firstDate} to ${result.collectionPeriod.lastDate})`;
  const lines: string[] = [
    `CrUX CWV (${result.targetType}): ${result.resolvedTarget}${fallbackNote}${period}`,
    "",
  ];
  for (const key of CWV_METRIC_KEYS) {
    const metric = result.metrics[key];
    if (metric === undefined) continue;
    const p75Text =
      metric.p75 === null ? "n/a" : `${String(metric.p75)}${metric.unit}`;
    const ratingText = metric.rating ?? "UNKNOWN";
    lines.push(
      `  ${metric.shortName.padEnd(6)} p75=${p75Text.padEnd(10)} ${ratingText}`,
    );
  }
  return lines.join("\n");
}

function formatCruxHistory(result: CruxHistoryResult): string {
  if (!result.found) {
    return `CrUX History: No data for ${result.requestedTarget}\n  ${result.message}`;
  }
  const fallbackNote = result.usedOriginFallback ? " [origin fallback]" : "";
  const lines: string[] = [
    `CrUX History (${result.targetType}, ${String(result.weeks)}w): ${result.resolvedTarget}${fallbackNote}`,
    "",
  ];
  for (const key of CWV_METRIC_KEYS) {
    const metric = result.metrics[key];
    if (metric === undefined) continue;
    const latest =
      metric.latest === null ? "n/a" : `${String(metric.latest)}${metric.unit}`;
    const delta =
      metric.fourWeekDelta === null
        ? "n/a"
        : `${metric.fourWeekDelta >= 0 ? "+" : ""}${String(metric.fourWeekDelta)}${metric.unit}`;
    const range =
      metric.min === null || metric.max === null
        ? "n/a"
        : `${String(metric.min)}..${String(metric.max)}${metric.unit}`;
    lines.push(
      `  ${metric.shortName.padEnd(6)} latest=${latest.padEnd(10)} ${(metric.latestRating ?? "UNKNOWN").padEnd(18)} 4w=${delta.padEnd(10)} range=${range}`,
    );
  }
  return lines.join("\n");
}

export async function perfPsiCommand(
  options: PerfPsiCommandOptions,
  deps: PerfCommandDeps = {},
): Promise<PsiResult> {
  const result = await runPageSpeedInsights(options.url, {
    apiKey: options.apiKey,
    strategy: options.strategy,
    categories: options.categories,
    fetchImpl: deps.fetchImpl,
  });
  console.log(
    options.json
      ? JSON.stringify(result, null, 2)
      : formatLighthouseSummary("PageSpeed Insights", result),
  );
  return result;
}

export async function perfCwvCommand(
  options: PerfCwvCommandOptions,
  deps: PerfCommandDeps = {},
): Promise<CruxRecordResult> {
  const queryTarget = options.originMode
    ? { origin: new URL(options.target).origin }
    : { url: options.target };
  const result = await queryCruxRecord({
    ...queryTarget,
    formFactor: options.formFactor,
    fallbackOrigin: options.fallbackOrigin,
    apiKey: options.apiKey,
    fetchImpl: deps.fetchImpl,
  });
  console.log(
    options.json ? JSON.stringify(result, null, 2) : formatCruxRecord(result),
  );
  return result;
}

export async function perfHistoryCommand(
  options: PerfHistoryCommandOptions,
  deps: PerfCommandDeps = {},
): Promise<CruxHistoryResult> {
  const queryTarget = options.originMode
    ? { origin: new URL(options.target).origin }
    : { url: options.target };
  const result = await queryCruxHistory({
    ...queryTarget,
    formFactor: options.formFactor,
    fallbackOrigin: options.fallbackOrigin,
    weeks: options.weeks,
    apiKey: options.apiKey,
    fetchImpl: deps.fetchImpl,
  });
  console.log(
    options.json ? JSON.stringify(result, null, 2) : formatCruxHistory(result),
  );
  return result;
}

function printLocalOutput(
  report: LocalLighthouseResult,
  minScoreCheck: MinScoreEvaluation | null,
  json: boolean,
): void {
  if (json) {
    console.log(JSON.stringify({ ...report, minScoreCheck }, null, 2));
    return;
  }
  console.log(formatLighthouseSummary("Local Lighthouse", report));
  if (report.htmlOutPath !== null) {
    console.log(`\nHTML report: ${report.htmlOutPath}`);
  }
  if (minScoreCheck !== null && !minScoreCheck.passed) {
    console.log("\nMinimum score failures:");
    for (const fail of minScoreCheck.failures) {
      const actualText = fail.actual === null ? "n/a" : String(fail.actual);
      console.log(
        `  - ${fail.category}: ${actualText} < ${String(fail.required)}`,
      );
    }
  }
}

export async function perfLocalCommand(
  options: PerfLocalCommandOptions,
  deps: PerfCommandDeps = {},
): Promise<{
  report: LocalLighthouseResult;
  minScoreCheck: MinScoreEvaluation | null;
}> {
  const startServer = deps.ensureDevServerImpl ?? ensureDevServer;
  const runLighthouse = deps.runLocalLighthouseImpl ?? runLocalLighthouse;

  const isUrlTarget = isHttpUrl(options.target);
  if (isUrlTarget && options.route !== undefined) {
    throw new Error(
      `Unexpected route "${options.route}" when target is already a URL ("${options.target}").`,
    );
  }

  let server: DevServerHandle | null = null;
  const signals = attachSignalCleanups("toolkit perf local");

  try {
    let auditUrl = options.target;
    if (!isUrlTarget) {
      const entry = resolvePackage(options.target);
      const route = options.route ?? entry.defaultRoute;
      server = await startServer(entry, {
        mode: options.dev ? "dev" : "preview",
        envOverrides: entry.serverEnv,
        registerCleanup: signals.registerCleanup,
      });
      auditUrl = new URL(route, server.baseUrl).toString();
    }

    const report = await runLighthouse({
      url: auditUrl,
      preset: options.preset,
      categories: options.categories,
      htmlOutPath: options.htmlOutPath,
    });

    const minScoreCheck =
      options.minScores === undefined
        ? null
        : evaluateMinScores(report.scores, options.minScores);

    printLocalOutput(report, minScoreCheck, options.json);

    if (minScoreCheck !== null && !minScoreCheck.passed) {
      const summary = minScoreCheck.failures
        .map((fail) => {
          const actualText = fail.actual === null ? "n/a" : String(fail.actual);
          return `${fail.category}=${actualText} (min ${String(fail.required)})`;
        })
        .join(", ");
      throw new Error(`Lighthouse score threshold failed: ${summary}`);
    }

    return { report, minScoreCheck };
  } finally {
    if (server !== null) {
      await server.stop();
    }
    signals.detach();
  }
}
