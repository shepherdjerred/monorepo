import { resolvePackage } from "#lib/screenshot/catalog.ts";
import {
  ensureDevServer,
  type DevServerHandle,
  type EnsureDevServerOptions,
} from "#lib/screenshot/dev-server.ts";
import { attachSignalCleanups } from "#lib/screenshot/lifecycle.ts";
import type { PackageEntry } from "#lib/screenshot/types.ts";
import { auditSite, type SeoAuditResult } from "#lib/seo/audit.ts";

export type SeoCommandDeps = {
  fetchImpl?: typeof fetch | undefined;
  ensureDevServerImpl?:
    | ((
        entry: PackageEntry,
        options?: EnsureDevServerOptions,
      ) => Promise<DevServerHandle>)
    | undefined;
};

export type SeoCheckCommandOptions = {
  target: string;
  route?: string | undefined;
  limit: number;
  concurrency: number;
  maxLinks: number;
  checkLinks: boolean;
  checkAi: boolean;
  dev: boolean;
  strict: boolean;
  json: boolean;
};

function isHttpUrl(value: string): boolean {
  return /^https?:\/\//iu.test(value);
}

function formatSeoAuditReport(result: SeoAuditResult): string {
  const aiSearchBlocked = result.robots.aiPolicy.aiSearchBlocked;
  const aiTrainingBlocked = result.robots.aiPolicy.aiTrainingBlocked;
  const llmsLine = result.llms.found
    ? `found (heading: ${result.llms.hasHeading ? "yes" : "no"}, links checked: ${String(result.llms.linksChecked)}, broken: ${String(result.llms.linksBroken)}, llms-full.txt: ${result.llms.fullFound ? "found" : "none"})`
    : `not present (HTTP ${String(result.llms.status ?? "n/a")})`;

  const lines: string[] = [
    `SEO Audit: ${result.targetUrl}`,
    `  Pages audited: ${String(result.urlsAudited)} (discovered from sitemaps: ${String(result.urlsDiscovered)})`,
    `  Sitemaps checked: ${String(result.sitemapsChecked.length)}`,
    `  AI robots policy: search blocked=${result.robots.aiPolicy.searchBlocked.join(",") || "none"}, ai-search blocked=${aiSearchBlocked.join(",") || "none"}, ai-training blocked=${aiTrainingBlocked.join(",") || "none"}`,
    `  /llms.txt: ${llmsLine}`,
    `  OG images checked: ${String(result.ogImagesChecked)} (broken: ${String(result.ogImagesBroken)})`,
    `  JSON-LD images checked: ${String(result.jsonLdImagesChecked)} (broken: ${String(result.jsonLdImagesBroken)})`,
    `  Internal links checked: ${String(result.internalLinksChecked)} (broken: ${String(result.internalLinksBroken)}, redirect chains: ${String(result.internalLinkRedirectChains)})`,
    `  Issues: ${String(result.summary.errors)} error(s), ${String(result.summary.warnings)} warning(s)`,
  ];

  if (result.siteIssues.length > 0) {
    lines.push("", "Site issues:");
    for (const issue of result.siteIssues) {
      lines.push(
        `  [${issue.severity.toUpperCase()}] (${issue.code}) ${issue.message}`,
      );
    }
  }

  const pagesWithIssues = result.pages.filter((page) => page.issues.length > 0);
  if (pagesWithIssues.length > 0) {
    lines.push("", "Page issues:");
    for (const page of pagesWithIssues) {
      lines.push(`  ${page.url} (HTTP ${String(page.status ?? "err")}):`);
      for (const issue of page.issues) {
        lines.push(
          `    [${issue.severity.toUpperCase()}] (${issue.code}) ${issue.message}`,
        );
      }
    }
  }

  return lines.join("\n");
}

export async function seoCheckCommand(
  options: SeoCheckCommandOptions,
  deps: SeoCommandDeps = {},
): Promise<SeoAuditResult> {
  const startServer = deps.ensureDevServerImpl ?? ensureDevServer;
  const isUrlTarget = isHttpUrl(options.target);
  let server: DevServerHandle | null = null;
  const signals = attachSignalCleanups("toolkit seo check");

  try {
    let targetUrl: string;
    let rewriteSitemapOriginTo: string | undefined;
    let singlePage = false;

    if (isUrlTarget) {
      const base = new URL(options.target);
      if (options.route === undefined) {
        targetUrl = base.toString();
      } else {
        targetUrl = new URL(options.route, base.origin).toString();
        singlePage = options.route !== "/";
      }
    } else {
      const entry = resolvePackage(options.target);
      server = await startServer(entry, {
        mode: options.dev ? "dev" : "preview",
        envOverrides: entry.serverEnv,
        registerCleanup: signals.registerCleanup,
      });
      const route = options.route ?? entry.defaultRoute;
      targetUrl = new URL(route, server.baseUrl).toString();
      rewriteSitemapOriginTo = server.baseUrl;
      singlePage = options.route !== undefined && options.route !== "/";
    }

    const result = await auditSite({
      targetUrl,
      limit: options.limit,
      concurrency: options.concurrency,
      maxLinks: options.maxLinks,
      checkLinks: options.checkLinks,
      checkAi: options.checkAi,
      singlePage,
      rewriteSitemapOriginTo,
      fetchImpl: deps.fetchImpl,
    });

    console.log(
      options.json
        ? JSON.stringify(result, null, 2)
        : formatSeoAuditReport(result),
    );

    if (result.summary.errors > 0) {
      throw new Error(
        `SEO audit failed with ${String(result.summary.errors)} error(s) and ${String(result.summary.warnings)} warning(s).`,
      );
    }
    if (options.strict && result.summary.warnings > 0) {
      throw new Error(
        `SEO audit failed in --strict mode with ${String(result.summary.warnings)} warning(s).`,
      );
    }

    return result;
  } finally {
    if (server !== null) {
      await server.stop();
    }
    signals.detach();
  }
}
