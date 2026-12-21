import {
  formatMicrosUsd,
  type AccountDailyBudgetSummary,
  type BudgetSimulationResult,
} from "@shepherdjerred/ops-clients/pinterest/budget.ts";
import type {
  PinterestAd,
  PinterestAdAccount,
  PinterestAdGroup,
  PinterestAnalyticsRow,
  PinterestAudience,
  PinterestBoard,
  PinterestCampaign,
  PinterestConversionTag,
  PinterestKeyword,
  PinterestPageVisitEvent,
  PinterestPin,
} from "@shepherdjerred/ops-clients/pinterest/schemas.ts";

function cell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined || value === "") return "—";
  return String(value)
    .replaceAll("|", String.raw`\|`)
    .replaceAll("\n", " ");
}

function table(headers: readonly string[], rows: readonly string[][]): string {
  const lines = [
    `| ${headers.join(" | ")} |`,
    `| ${headers.map(() => "---").join(" | ")} |`,
  ];
  for (const row of rows) {
    lines.push(`| ${row.join(" | ")} |`);
  }
  return lines.join("\n");
}

function sumMetric(
  a: number | null | undefined,
  b: number | null | undefined,
): number {
  return (a ?? 0) + (b ?? 0);
}

function rowSpendMicros(row: PinterestAnalyticsRow): number {
  if (
    row.SPEND_IN_MICRO_DOLLAR !== null &&
    row.SPEND_IN_MICRO_DOLLAR !== undefined
  ) {
    return row.SPEND_IN_MICRO_DOLLAR;
  }
  if (row.SPEND_IN_DOLLAR !== null && row.SPEND_IN_DOLLAR !== undefined) {
    return Math.round(row.SPEND_IN_DOLLAR * 1_000_000);
  }
  return 0;
}

export function formatAccountsMarkdown(
  accounts: readonly PinterestAdAccount[],
): string {
  const lines = ["## Pinterest Ad Accounts", ""];
  if (accounts.length === 0) {
    lines.push("No accessible ad accounts found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Name", "Currency", "Country", "Owner", "Permissions"],
      accounts.map((a) => [
        cell(a.id),
        cell(a.name),
        cell(a.currency),
        cell(a.country),
        cell(a.owner?.username),
        cell(a.permissions?.join(", ")),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatBudgetMarkdown(
  accountId: string,
  summary: AccountDailyBudgetSummary,
): string {
  const lines = [
    `## Pinterest Daily Budget (${accountId})`,
    "",
    `- **Active Daily Cap:** ${formatMicrosUsd(summary.activeDailyMicros)}/day`,
    `- **Configured Limit:** ${formatMicrosUsd(summary.limitMicros)}/day`,
    `- **Remaining Headroom:** ${formatMicrosUsd(summary.remainingMicros)}/day`,
    `- **Status:** ${summary.exceeded ? "OVER LIMIT" : summary.uncappedActiveIds.length > 0 ? `UNCAPPED (${summary.uncappedActiveIds.join(", ")})` : "OK"}`,
    "",
  ];
  if (summary.campaigns.length === 0) {
    lines.push("No campaigns found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["Campaign ID", "Name", "Status", "Effective Daily", "Source"],
      summary.campaigns.map((c) => [
        cell(c.campaignId),
        cell(c.campaignName),
        cell(c.status),
        formatMicrosUsd(c.effectiveDailyMicros),
        cell(c.source),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatBudgetSimulationMarkdown(
  sim: BudgetSimulationResult,
): string {
  const lines = [
    `- **Before:** ${formatMicrosUsd(sim.before.activeDailyMicros)}/day (limit ${formatMicrosUsd(sim.before.limitMicros)}/day)`,
    `- **Projected After:** ${formatMicrosUsd(sim.after.activeDailyMicros)}/day (remaining ${formatMicrosUsd(sim.after.remainingMicros)}/day)`,
    `- **Guardrail:** ${sim.allowed ? "PASS" : `BLOCKED — ${sim.reason ?? "over budget"}`}`,
  ];
  return lines.join("\n");
}

export function formatCampaignsMarkdown(
  campaigns: readonly PinterestCampaign[],
): string {
  const lines = ["## Pinterest Campaigns", ""];
  if (campaigns.length === 0) {
    lines.push("No campaigns found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Name", "Status", "Objective", "Daily Cap", "Lifetime Cap"],
      campaigns.map((c) => [
        cell(c.id),
        cell(c.name),
        cell(c.summary_status ?? c.status),
        cell(c.objective_type),
        formatMicrosUsd(c.daily_spend_cap),
        formatMicrosUsd(c.lifetime_spend_cap),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatAdGroupsMarkdown(
  adGroups: readonly PinterestAdGroup[],
  includeTargeting: boolean,
): string {
  const lines = ["## Pinterest Ad Groups", ""];
  if (adGroups.length === 0) {
    lines.push("No ad groups found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      [
        "ID",
        "Campaign",
        "Name",
        "Status",
        "Budget",
        "Type",
        "Bid",
        "Placement",
      ],
      adGroups.map((g) => [
        cell(g.id),
        cell(g.campaign_id),
        cell(g.name),
        cell(g.summary_status ?? g.status),
        formatMicrosUsd(g.budget_in_micro_currency),
        cell(g.budget_type),
        formatMicrosUsd(g.bid_in_micro_currency),
        cell(g.placement_group),
      ]),
    ),
  );
  if (includeTargeting) {
    for (const g of adGroups) {
      lines.push(
        "",
        `### Targeting: ${g.name} (${g.id})`,
        "```json",
        JSON.stringify(g.targeting_spec ?? {}, null, 2),
        "```",
      );
    }
  }
  return lines.join("\n");
}

export function formatAdsMarkdown(
  ads: readonly PinterestAd[],
  pinsById: ReadonlyMap<string, PinterestPin>,
): string {
  const lines = ["## Pinterest Ads", ""];
  if (ads.length === 0) {
    lines.push("No ads found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Ad Group", "Pin", "Name", "Status", "Review", "Destination"],
      ads.map((ad) => {
        const pin =
          ad.pin_id === null || ad.pin_id === undefined
            ? undefined
            : pinsById.get(ad.pin_id);
        const review =
          ad.rejected_reasons !== null &&
          ad.rejected_reasons !== undefined &&
          ad.rejected_reasons.length > 0
            ? `${ad.review_status ?? "REJECTED"}: ${ad.rejected_reasons.join(", ")}`
            : (ad.review_status ?? "—");
        return [
          cell(ad.id),
          cell(ad.ad_group_id),
          cell(ad.pin_id),
          cell(ad.name ?? pin?.title),
          cell(ad.summary_status ?? ad.status),
          cell(review),
          cell(ad.destination_url ?? pin?.link),
        ];
      }),
    ),
  );
  return lines.join("\n");
}

export function formatPinMarkdown(pin: PinterestPin): string {
  const lines = [
    `## Pinterest Pin ${pin.id}`,
    "",
    `- **Board:** ${cell(pin.board_id)}`,
    `- **Title:** ${cell(pin.title)}`,
    `- **Link:** ${cell(pin.link)}`,
    `- **Creative Type:** ${cell(pin.creative_type)}`,
    `- **Created:** ${cell(pin.created_at)}`,
    `- **Description:** ${cell(pin.description)}`,
    `- **Alt Text:** ${cell(pin.alt_text)}`,
  ];
  return lines.join("\n");
}

export function formatBoardsMarkdown(
  boards: readonly PinterestBoard[],
): string {
  const lines = ["## Pinterest Boards", ""];
  if (boards.length === 0) {
    lines.push("No boards found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Name", "Privacy", "Pins", "Followers"],
      boards.map((b) => [
        cell(b.id),
        cell(b.name),
        cell(b.privacy),
        cell(b.pin_count),
        cell(b.follower_count),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatPinsMarkdown(pins: readonly PinterestPin[]): string {
  const lines = ["## Pinterest Pins", ""];
  if (pins.length === 0) {
    lines.push("No pins found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Board", "Title", "Link", "Created"],
      pins.map((p) => [
        cell(p.id),
        cell(p.board_id),
        cell(p.title),
        cell(p.link),
        cell(p.created_at),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatAnalyticsMarkdown(
  title: string,
  rows: readonly PinterestAnalyticsRow[],
): string {
  const lines = [`## ${title}`, ""];
  if (rows.length === 0) {
    lines.push("No analytics rows returned.");
    return lines.join("\n");
  }
  const hasTargeting = rows.some((r) => r.TARGETING_TYPE !== undefined);
  const headers = [
    "Date",
    ...(hasTargeting ? ["Targeting", "Value"] : ["Entity"]),
    "Spend",
    "Impr",
    "Clicks",
    "Outbound",
    "Saves",
    "CTR",
    "eCPC",
    "Leads",
    "Conv",
  ];
  lines.push(
    table(
      headers,
      rows.map((r) => {
        const spend = rowSpendMicros(r);
        const impr = sumMetric(r.IMPRESSION_1, r.IMPRESSION_2);
        const clicks = sumMetric(r.CLICKTHROUGH_1, r.CLICKTHROUGH_2);
        const outbound = sumMetric(r.OUTBOUND_CLICK_1, r.OUTBOUND_CLICK_2);
        const saves = sumMetric(r.SAVE_1, r.SAVE_2);
        const ctr =
          r.CTR !== null && r.CTR !== undefined
            ? `${(r.CTR * 100).toFixed(2)}%`
            : impr > 0
              ? `${((clicks / impr) * 100).toFixed(2)}%`
              : "—";
        const entity =
          r.AD_ID ?? r.AD_GROUP_ID ?? r.CAMPAIGN_ID ?? r.AD_ACCOUNT_ID ?? "—";
        const keyCols = hasTargeting
          ? [cell(r.TARGETING_TYPE), cell(r.TARGETING_VALUE)]
          : [cell(entity)];
        return [
          cell(r.DATE),
          ...keyCols,
          formatMicrosUsd(spend),
          String(impr),
          String(clicks),
          String(outbound),
          String(saves),
          ctr,
          formatMicrosUsd(r.ECPC_IN_MICRO_DOLLAR),
          String(r.TOTAL_LEAD ?? 0),
          String(r.TOTAL_CONVERSIONS ?? 0),
        ];
      }),
    ),
  );
  return lines.join("\n");
}

export function formatAudiencesMarkdown(
  audiences: readonly PinterestAudience[],
): string {
  const lines = ["## Pinterest Audiences", ""];
  if (audiences.length === 0) {
    lines.push("No audiences found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Name", "Type", "Size", "Status"],
      audiences.map((a) => [
        cell(a.id),
        cell(a.name),
        cell(a.audience_type),
        cell(a.size),
        cell(a.status),
      ]),
    ),
  );
  return lines.join("\n");
}

export function formatTagsMarkdown(
  tags: readonly PinterestConversionTag[],
  pageVisits: readonly PinterestPageVisitEvent[],
): string {
  const lines = ["## Pinterest Conversion Tags", ""];
  if (tags.length === 0) {
    lines.push("No conversion tags found.");
  } else {
    lines.push(
      table(
        ["ID", "Name", "Status", "Enhanced Match", "Last Fired"],
        tags.map((t) => [
          cell(t.id),
          cell(t.name),
          cell(t.status),
          cell(t.enhanced_match_status),
          t.last_fired_time_ms === null || t.last_fired_time_ms === undefined
            ? "—"
            : new Date(t.last_fired_time_ms).toISOString(),
        ]),
      ),
    );
  }
  lines.push(
    "",
    `Recent page_visit events observed: ${String(pageVisits.length)}`,
  );
  return lines.join("\n");
}

export function formatKeywordsMarkdown(
  keywords: readonly PinterestKeyword[],
): string {
  const lines = ["## Pinterest Keywords", ""];
  if (keywords.length === 0) {
    lines.push("No keywords found.");
    return lines.join("\n");
  }
  lines.push(
    table(
      ["ID", "Value", "Match", "Bid", "Parent", "Archived"],
      keywords.map((k) => [
        cell(k.id),
        cell(k.value),
        cell(k.match_type),
        formatMicrosUsd(k.bid),
        cell(k.parent_id),
        String(k.archived ?? false),
      ]),
    ),
  );
  return lines.join("\n");
}
