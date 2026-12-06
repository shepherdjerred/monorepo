import type {
  AnalyticsSectionData,
  BingSectionData,
  EdgeSectionData,
  GscSectionData,
  InsightsReport,
  SectionResult,
  SeoSectionData,
} from "./report-types.ts";

function pct(ratio: number): string {
  return `${(ratio * 100).toFixed(1)}%`;
}

function escapeCell(value: string): string {
  return value.replaceAll("|", String.raw`\|`).replaceAll("\n", " ");
}

function formatGscSection(section: SectionResult<GscSectionData>): string[] {
  const lines = ["## Google Search Console"];
  if (section.status !== "ok") {
    lines.push(`_${section.reason}_`);
    return lines;
  }
  const d = section.data;
  lines.push(
    `Property: \`${d.siteUrl}\` (${d.startDate} to ${d.endDate})`,
    `- Clicks: **${String(d.clicks)}** | Impressions: **${String(d.impressions)}** | CTR: **${pct(d.ctr)}** | Avg Position: **${d.position.toFixed(1)}**`,
    `- Registered sitemaps: **${String(d.sitemapsCount)}**${d.sitemaps.length > 0 ? ` (${d.sitemaps.join(", ")})` : ""}`,
  );
  if (d.sitemapNotice !== null) {
    lines.push(`- Note: ${d.sitemapNotice}`);
  }
  if (d.topQueries.length > 0) {
    lines.push(
      "",
      "### Top Queries",
      "| Query | Clicks | Impressions | CTR | Position |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const row of d.topQueries) {
      lines.push(
        `| ${escapeCell(row.query)} | ${String(row.clicks)} | ${String(row.impressions)} | ${pct(row.ctr)} | ${row.position.toFixed(1)} |`,
      );
    }
  }
  if (d.strikingDistanceQueries.length > 0) {
    lines.push(
      "",
      "### Striking-Distance Queries (Pos 5-20, CTR < 3%)",
      "| Query | Impressions | Clicks | CTR | Position |",
      "| --- | ---: | ---: | ---: | ---: |",
    );
    for (const row of d.strikingDistanceQueries) {
      lines.push(
        `| ${escapeCell(row.query)} | ${String(row.impressions)} | ${String(row.clicks)} | ${pct(row.ctr)} | ${row.position.toFixed(1)} |`,
      );
    }
  }
  return lines;
}

function formatBingSection(section: SectionResult<BingSectionData>): string[] {
  const lines = ["## Bing Webmaster Tools"];
  if (section.status !== "ok") {
    lines.push(`_${section.reason}_`);
    return lines;
  }
  const d = section.data;
  lines.push(
    `Property: \`${d.siteUrl}\``,
    `- Traffic: **${String(d.clicks)}** clicks | **${String(d.impressions)}** impressions`,
    `- Registered sitemaps: **${String(d.sitemapsCount)}** | Crawl issues: **${String(d.issuesCount)}**`,
  );
  if (d.latestCrawl !== null) {
    const c = d.latestCrawl;
    lines.push(
      `- Latest crawl (${c.date}): in-index=${String(c.inIndex)}, crawled=${String(c.crawledPages)}, errors=${String(c.crawlErrors)} (4xx=${String(c.code4xx)}, 5xx=${String(c.code5xx)})`,
    );
  }
  if (d.sitemapNotice !== null) {
    lines.push(`- Note: ${d.sitemapNotice}`);
  }
  if (d.topIssues.length > 0) {
    lines.push("", "| Issue URL | HTTP | Issues |", "| --- | ---: | ---: |");
    for (const issue of d.topIssues) {
      lines.push(
        `| ${escapeCell(issue.url)} | ${String(issue.httpCode)} | ${String(issue.issues)} |`,
      );
    }
  }
  return lines;
}

function formatEdgeSection(section: SectionResult<EdgeSectionData>): string[] {
  const lines = ["## Cloudflare Edge & AI Bots"];
  if (section.status !== "ok") {
    lines.push(`_${section.reason}_`);
    return lines;
  }
  const d = section.data;
  const s = d.hostStatuses;
  lines.push(
    `Zone: \`${d.zoneName}\` | Host filter: \`${d.host}\``,
    `- Zone summary (${String(d.summaryDays)}d): **${String(d.zoneRequests)}** requests | **${String(d.zoneUniques)}** uniques | cache hit **${pct(d.zoneCacheHitRatio)}**`,
    `- Host statuses (${String(d.adaptiveDays)}d): total=${String(s.total)} (2xx=${String(s.status2xx)}, 3xx=${String(s.status3xx)}, 4xx=${String(s.status4xx)}, 5xx=${String(s.status5xx)})`,
    `- AI bot traffic (${String(d.adaptiveDays)}d): ai-search=**${String(d.aiSearchRequests)}**, ai-training=**${String(d.aiTrainingRequests)}**`,
  );
  if (d.bots.length > 0) {
    lines.push(
      "",
      "| Bot | Category | Requests | 4xx | 5xx | Error Rate |",
      "| --- | --- | ---: | ---: | ---: | ---: |",
    );
    for (const bot of d.bots.slice(0, 15)) {
      lines.push(
        `| ${escapeCell(bot.botName)} | ${bot.category} | ${String(bot.requests)} | ${String(bot.errors4xx)} | ${String(bot.errors5xx)} | ${bot.errorRatePct.toFixed(1)}% |`,
      );
    }
  }
  return lines;
}

function formatAnalyticsSection(
  section: SectionResult<AnalyticsSectionData>,
): string[] {
  const lines = ["## First-Party Analytics & AI Referrals"];
  if (section.status !== "ok") {
    lines.push(`_${section.reason}_`);
    return lines;
  }
  const d = section.data;
  const lcp =
    d.p75LcpMs === null ? "n/a" : `${String(Math.round(d.p75LcpMs))}ms`;
  const inp =
    d.p75InpMs === null ? "n/a" : `${String(Math.round(d.p75InpMs))}ms`;
  const cls = d.p75Cls === null ? "n/a" : d.p75Cls.toFixed(3);
  lines.push(
    `Site key: \`${d.siteKey}\` (${d.hostname}, ${String(d.windowDays)}d)`,
    `- Traffic: **${String(d.pageviewsWindow)}** pageviews | **${String(d.uniqueVisitorsWindow)}** unique visitors | **${String(d.sessionsWindow)}** sessions`,
    `- Field CWV (p75): LCP=${lcp}, INP=${inp}, CLS=${cls} | 24h friction: rageclicks=${String(d.rageclicks24h)}, dead-clicks=${String(d.deadClicks24h)}, exceptions=${String(d.exceptions24h)}`,
  );
  if (d.aiReferrals === null) {
    lines.push(
      `- AI Referrals: _unavailable (${d.aiReferralsUnavailableReason ?? "unknown"})_`,
    );
  } else {
    lines.push(
      `- AI Referrals: **${String(d.aiReferrals.pageviews)}** pageviews (${String(d.aiReferrals.uniqueVisitors)} visitors, **${d.aiReferrals.sharePercent.toFixed(2)}%** of traffic)`,
    );
    if (d.aiReferrals.byProvider.length > 0) {
      lines.push(
        "",
        "| AI Provider | Pageviews | Unique Visitors |",
        "| --- | ---: | ---: |",
      );
      for (const provider of d.aiReferrals.byProvider) {
        lines.push(
          `| ${escapeCell(provider.label)} | ${String(provider.pageviews)} | ${String(provider.uniqueVisitors)} |`,
        );
      }
    }
  }
  return lines;
}

function formatSeoSection(section: SectionResult<SeoSectionData>): string[] {
  const lines = ["## Live SEO & AI-Readiness Check"];
  if (section.status !== "ok") {
    lines.push(`_${section.reason}_`);
    return lines;
  }
  const d = section.data;
  lines.push(
    `- Audited **${String(d.urlsAudited)}**/${String(d.urlsDiscovered)} discovered page(s): **${String(d.errors)}** error(s), **${String(d.warnings)}** warning(s)`,
    `- AI robots policy: search blocked=${d.searchBlocked.join(", ") || "none"} | ai-search blocked=${d.aiSearchBlocked.join(", ") || "none"} | ai-training blocked=${d.aiTrainingBlocked.join(", ") || "none"}`,
    `- \`/llms.txt\`: ${d.llmsFound ? `present (${String(d.llmsLinksBroken)} broken link(s))` : "not present"} | Broken OG images: ${String(d.ogImagesBroken)} | Broken JSON-LD images: ${String(d.jsonLdImagesBroken)} | Broken internal links: ${String(d.internalLinksBroken)} (${String(d.internalLinkRedirectChains)} redirect chains)`,
  );
  if (d.topIssues.length > 0) {
    lines.push("");
    for (const issue of d.topIssues) {
      lines.push(
        `- [${issue.severity.toUpperCase()}] \`${issue.code}\`: ${issue.message}`,
      );
    }
  }
  return lines;
}

/** Render a unified InsightsReport as crisp Markdown tables. */
export function formatInsightsReportMarkdown(report: InsightsReport): string {
  const lines: string[] = [
    `# Web Insights Report: ${report.target.host}`,
    `Window: ${String(report.days)}d | Generated: ${report.generatedAt}`,
  ];

  if (report.highlights.length > 0) {
    lines.push("", "## Highlights");
    for (const highlight of report.highlights) {
      lines.push(`- ${highlight}`);
    }
  }

  lines.push(
    "",
    ...formatGscSection(report.gsc),
    "",
    ...formatBingSection(report.bing),
    "",
    ...formatEdgeSection(report.edge),
    "",
    ...formatAnalyticsSection(report.analytics),
    "",
    ...formatSeoSection(report.seo),
  );

  return lines.join("\n");
}
