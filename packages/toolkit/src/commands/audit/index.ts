import {
  evaluateAxeThreshold,
  runAxeAudit,
  type AxeAuditResult,
  type AxeColorSchemeMode,
  type AxeFailOn,
  type AxeViewportMode,
  type RunAxeAuditOptions,
} from "#lib/audit/axe.ts";
import {
  runBuiltSiteHealth,
  type BuiltSiteHealthResult,
  type RunBuiltSiteHealthOptions,
} from "#lib/audit/built-site-health.ts";
import {
  evaluateMinScores,
  runLocalLighthouse,
  type LocalLighthouseResult,
  type MinScoreEvaluation,
  type MinScoreThresholds,
  type RunLocalLighthouseOptions,
} from "#lib/perf/local-lighthouse.ts";
import type { PsiStrategy } from "@shepherdjerred/ops-clients/web-insights/psi.ts";
import { resolvePackage } from "#lib/screenshot/catalog.ts";
import {
  ensureDevServer,
  type DevServerHandle,
  type EnsureDevServerOptions,
} from "#lib/screenshot/dev-server.ts";
import { attachSignalCleanups } from "#lib/screenshot/lifecycle.ts";
import type { PackageEntry } from "#lib/screenshot/types.ts";
import {
  auditSite,
  type SeoAuditOptions,
  type SeoAuditResult,
} from "#lib/seo/audit.ts";
import { formatAuditBatteryReport, type AuditBatteryResult } from "./format.ts";

export type AuditPresetMode = "mobile" | "desktop" | "both";

export type AuditCommandOptions = {
  readonly target: string;
  readonly routes?: readonly string[] | undefined;
  readonly maxRoutes: number;
  readonly viewport: AxeViewportMode;
  readonly colorScheme: AxeColorSchemeMode;
  readonly preset: AuditPresetMode;
  readonly minScores?: MinScoreThresholds | undefined;
  readonly failOn: AxeFailOn;
  readonly dev: boolean;
  readonly limit: number;
  readonly maxLinks: number;
  readonly skipAxe: boolean;
  readonly skipLighthouse: boolean;
  readonly skipSeo: boolean;
  readonly skipSiteHealth: boolean;
  readonly json: boolean;
};

export type AuditCommandDeps = {
  readonly ensureDevServerImpl?:
    | ((
        entry: PackageEntry,
        options?: EnsureDevServerOptions,
      ) => Promise<DevServerHandle>)
    | undefined;
  readonly runAxeAuditImpl?:
    | ((options: RunAxeAuditOptions) => Promise<AxeAuditResult>)
    | undefined;
  readonly runLocalLighthouseImpl?:
    | ((options: RunLocalLighthouseOptions) => Promise<LocalLighthouseResult>)
    | undefined;
  readonly auditSiteImpl?:
    | ((options: SeoAuditOptions) => Promise<SeoAuditResult>)
    | undefined;
  readonly runBuiltSiteHealthImpl?:
    | ((options: RunBuiltSiteHealthOptions) => Promise<BuiltSiteHealthResult>)
    | undefined;
};

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

function resolveAuditUrls(params: {
  baseOrigin: string;
  defaultPath: string;
  explicitRoutes: readonly string[] | undefined;
  maxRoutes: number;
  seoResult: SeoAuditResult | null;
}): string[] {
  if (params.explicitRoutes !== undefined && params.explicitRoutes.length > 0) {
    return params.explicitRoutes.map((route) =>
      new URL(route, params.baseOrigin).toString(),
    );
  }
  const urls: string[] = [
    new URL(params.defaultPath, params.baseOrigin).toString(),
  ];
  if (params.maxRoutes > 1 && params.seoResult !== null) {
    for (const page of params.seoResult.pages) {
      if (urls.length >= params.maxRoutes) {
        break;
      }
      if (!urls.includes(page.url)) {
        urls.push(page.url);
      }
    }
  }
  return urls;
}

function expandPresets(preset: AuditPresetMode): PsiStrategy[] {
  return preset === "both" ? ["mobile", "desktop"] : [preset];
}

async function runLighthouseBattery(params: {
  url: string;
  preset: AuditPresetMode;
  minScores: MinScoreThresholds | undefined;
  runLighthouse: (
    options: RunLocalLighthouseOptions,
  ) => Promise<LocalLighthouseResult>;
  failures: string[];
}): Promise<NonNullable<AuditBatteryResult["lighthouse"]>> {
  const runs: LocalLighthouseResult[] = [];
  const evaluations: { preset: string; evaluation: MinScoreEvaluation }[] = [];

  for (const strategy of expandPresets(params.preset)) {
    const report = await params.runLighthouse({
      url: params.url,
      preset: strategy,
    });
    runs.push(report);
    if (params.minScores !== undefined) {
      const evaluation = evaluateMinScores(report.scores, params.minScores);
      evaluations.push({ preset: strategy, evaluation });
      if (!evaluation.passed) {
        const detail = evaluation.failures
          .map(
            (fail) =>
              `${fail.category}=${String(fail.actual ?? "n/a")}<${String(fail.required)}`,
          )
          .join(", ");
        params.failures.push(
          `Lighthouse (${strategy}) threshold failed: ${detail}`,
        );
      }
    }
  }

  return { runs, evaluations };
}

async function executeAuditChecks(params: {
  options: AuditCommandOptions;
  deps: AuditCommandDeps;
  baseOrigin: string;
  defaultPath: string;
  rewriteSitemapOriginTo: string | undefined;
  packageEntry: PackageEntry | null;
}): Promise<{
  failures: string[];
  axe: AuditBatteryResult["axe"];
  lighthouse: AuditBatteryResult["lighthouse"];
  seo: AuditBatteryResult["seo"];
  siteHealth: AuditBatteryResult["siteHealth"];
}> {
  const { options, deps, baseOrigin, defaultPath, packageEntry } = params;
  const runAxe = deps.runAxeAuditImpl ?? runAxeAudit;
  const runLighthouse = deps.runLocalLighthouseImpl ?? runLocalLighthouse;
  const runSeo = deps.auditSiteImpl ?? auditSite;
  const runSiteHealth = deps.runBuiltSiteHealthImpl ?? runBuiltSiteHealth;

  const primaryUrl = new URL(
    options.routes?.[0] ?? defaultPath,
    baseOrigin,
  ).toString();
  const failures: string[] = [];

  const seo = options.skipSeo
    ? null
    : await runSeo({
        targetUrl: primaryUrl,
        limit: options.limit,
        maxLinks: options.maxLinks,
        rewriteSitemapOriginTo: params.rewriteSitemapOriginTo,
      });
  if (seo !== null && seo.summary.errors > 0) {
    failures.push(
      `SEO check found ${String(seo.summary.errors)} error(s) (${String(seo.summary.warnings)} warning(s))`,
    );
  }

  let axe: AuditBatteryResult["axe"] = null;
  if (!options.skipAxe) {
    const axeUrls = resolveAuditUrls({
      baseOrigin,
      defaultPath,
      explicitRoutes: options.routes,
      maxRoutes: options.maxRoutes,
      seoResult: seo,
    });
    const axeResult = await runAxe({
      urls: axeUrls,
      viewport: options.viewport,
      colorScheme: options.colorScheme,
    });
    const evaluation = evaluateAxeThreshold(axeResult, options.failOn);
    if (!evaluation.passed) {
      failures.push(
        `axe-core found ${String(evaluation.failingCount)} violation(s) at or above "${options.failOn}" impact`,
      );
    }
    axe = { result: axeResult, evaluation };
  }

  const lighthouse = options.skipLighthouse
    ? null
    : await runLighthouseBattery({
        url: primaryUrl,
        preset: options.preset,
        minScores: options.minScores,
        runLighthouse,
        failures,
      });

  let siteHealth: BuiltSiteHealthResult | null = null;
  if (packageEntry !== null && !options.dev && !options.skipSiteHealth) {
    siteHealth = await runSiteHealth({ packageDir: packageEntry.cwd });
    if (siteHealth.applicable && !siteHealth.passed) {
      failures.push(
        `Built site health failed for ${siteHealth.hostname ?? packageEntry.alias} with ${String(siteHealth.errors.length)} error(s)`,
      );
    }
  }

  return { failures, axe, lighthouse, seo, siteHealth };
}

/** Single-boot local site quality battery: SEO + axe-core + Lighthouse + built-site-health. */
export async function auditCommand(
  options: AuditCommandOptions,
  deps: AuditCommandDeps = {},
): Promise<AuditBatteryResult> {
  const startServer = deps.ensureDevServerImpl ?? ensureDevServer;
  const isUrlTarget = isHttpUrl(options.target);
  let server: DevServerHandle | null = null;
  let packageEntry: PackageEntry | null = null;
  const signals = attachSignalCleanups("toolkit audit");

  try {
    let baseOrigin: string;
    let defaultPath = "/";
    let rewriteSitemapOriginTo: string | undefined;
    const mode: AuditBatteryResult["mode"] = isUrlTarget
      ? "live-url"
      : options.dev
        ? "dev"
        : "preview";

    if (isUrlTarget) {
      const parsed = new URL(options.target);
      baseOrigin = parsed.origin;
      defaultPath = `${parsed.pathname}${parsed.search}` || "/";
    } else {
      packageEntry = resolvePackage(options.target);
      server = await startServer(packageEntry, {
        mode: options.dev ? "dev" : "preview",
        envOverrides: packageEntry.serverEnv,
        registerCleanup: signals.registerCleanup,
      });
      baseOrigin = server.baseUrl;
      defaultPath = packageEntry.defaultRoute;
      rewriteSitemapOriginTo = server.baseUrl;
    }

    const checks = await executeAuditChecks({
      options,
      deps,
      baseOrigin,
      defaultPath,
      rewriteSitemapOriginTo,
      packageEntry,
    });

    const result: AuditBatteryResult = {
      target: options.target,
      resolvedOrigin: baseOrigin,
      mode,
      passed: checks.failures.length === 0,
      failures: checks.failures,
      axe: checks.axe,
      lighthouse: checks.lighthouse,
      seo: checks.seo,
      siteHealth: checks.siteHealth,
    };

    console.log(
      options.json
        ? JSON.stringify(result, null, 2)
        : formatAuditBatteryReport(result),
    );

    if (!result.passed) {
      throw new Error(`Site audit failed: ${checks.failures.join("; ")}`);
    }
    return result;
  } finally {
    if (server !== null) {
      await server.stop();
    }
    signals.detach();
  }
}
