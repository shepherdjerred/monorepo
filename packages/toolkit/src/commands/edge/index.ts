import {
  formatBotsReport,
  formatDnsTable,
  formatHostsTable,
  formatPathsTable,
  formatR2Report,
  formatRumReport,
  formatSpeedTable,
  formatStatusesTable,
  formatSummaryTable,
  formatZonesTable,
} from "#commands/edge/format.ts";
import { optionalEnv } from "#lib/config.ts";
import type { BotCategoryFilter } from "@shepherdjerred/ops-clients/web-insights/edge-bots.ts";
import type { EdgeClient } from "@shepherdjerred/ops-clients/web-insights/edge-client.ts";
import type { RumSite } from "@shepherdjerred/ops-clients/web-insights/edge-types.ts";
import { formatJson } from "#lib/output/formatter.ts";

export type EdgeTimeWindow = {
  readonly label: string;
  readonly sinceIso: string;
  readonly untilIso: string;
  readonly sinceDate: string;
  readonly untilDate: string;
};

const HOUR_MS = 60 * 60 * 1000;
const DAY_MS = 24 * HOUR_MS;

export function parseSinceDurationMs(raw: string): number {
  const match = /^(\d+)([hd])$/iu.exec(raw.trim());
  if (match === null) {
    throw new Error(
      `Invalid --since value: "${raw}". Expected a duration like 24h, 7d, or 30d.`,
    );
  }
  const amount = Number.parseInt(match[1] ?? "0", 10);
  if (!Number.isSafeInteger(amount) || amount < 1) {
    throw new Error(
      `Invalid --since value: "${raw}". Expected a positive duration like 24h, 7d, or 30d.`,
    );
  }
  const unit = (match[2] ?? "h").toLowerCase();
  return amount * (unit === "d" ? DAY_MS : HOUR_MS);
}

export function buildTimeWindow(
  sinceLabel: string,
  now: Date = new Date(),
): EdgeTimeWindow {
  const durationMs = parseSinceDurationMs(sinceLabel);
  const until = now;
  const since = new Date(until.getTime() - durationMs);
  return {
    label: sinceLabel.trim().toLowerCase(),
    sinceIso: since.toISOString(),
    untilIso: until.toISOString(),
    sinceDate: since.toISOString().slice(0, 10),
    untilDate: until.toISOString().slice(0, 10),
  };
}

async function resolveAccountId(client: EdgeClient): Promise<string> {
  const fromEnv = optionalEnv("CLOUDFLARE_ACCOUNT_ID");
  if (fromEnv !== undefined) {
    return fromEnv;
  }
  const zones = await client.listZones();
  const accountId = zones.find((zone) => zone.accountId.length > 0)?.accountId;
  if (accountId === undefined) {
    throw new Error(
      "Unable to infer Cloudflare account ID from zones. Set CLOUDFLARE_ACCOUNT_ID or ensure CF_API_TOKEN has Zone:Read permission.",
    );
  }
  return accountId;
}

function matchRumSite(sites: readonly RumSite[], selector: string): RumSite {
  const needle = selector.trim();
  const lowered = needle.toLowerCase();
  const match = sites.find(
    (site) =>
      site.siteTag === needle ||
      site.host?.toLowerCase() === lowered ||
      site.zoneName?.toLowerCase() === lowered,
  );
  if (match !== undefined) {
    return match;
  }
  const available =
    sites.length > 0
      ? sites
          .map(
            (site) =>
              `${site.host ?? site.zoneName ?? "unnamed"} (${site.siteTag})`,
          )
          .join(", ")
      : "none";
  throw new Error(
    `RUM site "${selector}" not found. Available sites: ${available}`,
  );
}

export async function zonesCommand(
  client: EdgeClient,
  options: { readonly json: boolean },
): Promise<void> {
  const zones = await client.listZones();
  console.log(options.json ? formatJson(zones) : formatZonesTable(zones));
}

export async function summaryCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly since: string;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const zone = await client.resolveZone(options.zone);
  const summary = await client.getHttpSummary(zone.id, {
    sinceDate: window.sinceDate,
    untilDate: window.untilDate,
  });
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          since: window.sinceDate,
          until: window.untilDate,
          ...summary,
        })
      : formatSummaryTable(
          zone.name,
          window.sinceDate,
          window.untilDate,
          summary,
        ),
  );
}

export async function hostsCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly since: string;
    readonly limit: number;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const zone = await client.resolveZone(options.zone);
  const hosts = await client.getTopHosts(zone.id, {
    sinceIso: window.sinceIso,
    untilIso: window.untilIso,
    limit: options.limit,
  });
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          since: window.sinceIso,
          until: window.untilIso,
          hosts,
        })
      : formatHostsTable(zone.name, window.label, hosts),
  );
}

export async function pathsCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly host?: string | undefined;
    readonly since: string;
    readonly status?: string | undefined;
    readonly limit: number;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const zone = await client.resolveZone(options.zone);
  const paths = await client.getTopPaths(zone.id, {
    sinceIso: window.sinceIso,
    untilIso: window.untilIso,
    host: options.host,
    statusFilter: options.status,
    limit: options.limit,
  });
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          host: options.host ?? null,
          statusFilter: options.status ?? null,
          since: window.sinceIso,
          until: window.untilIso,
          paths,
        })
      : formatPathsTable(zone.name, window.label, paths),
  );
}

export async function statusesCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly host?: string | undefined;
    readonly since: string;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const zone = await client.resolveZone(options.zone);
  const statuses = await client.getStatusBreakdown(zone.id, {
    sinceIso: window.sinceIso,
    untilIso: window.untilIso,
    host: options.host,
  });
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          host: options.host ?? null,
          since: window.sinceIso,
          until: window.untilIso,
          statuses,
        })
      : formatStatusesTable(zone.name, window.label, statuses),
  );
}

export async function botsCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly host?: string | undefined;
    readonly since: string;
    readonly category: BotCategoryFilter;
    readonly includePaths: boolean;
    readonly includeSettings: boolean;
    readonly limit: number;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const zone = await client.resolveZone(options.zone);
  const [traffic, settings] = await Promise.all([
    client.getBotTraffic(zone.id, {
      sinceIso: window.sinceIso,
      untilIso: window.untilIso,
      host: options.host,
      category: options.category,
      includePaths: options.includePaths,
      limit: options.limit,
    }),
    options.includeSettings
      ? client.getBotSettings(zone.id)
      : Promise.resolve(undefined),
  ]);
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          host: options.host ?? null,
          category: options.category,
          since: window.sinceIso,
          until: window.untilIso,
          ...(settings === undefined ? {} : { settings }),
          ...traffic,
        })
      : formatBotsReport({
          zoneName: zone.name,
          windowLabel: window.label,
          category: options.category,
          includePaths: options.includePaths,
          traffic,
          settings,
        }),
  );
}

export async function rumCommand(
  client: EdgeClient,
  options: {
    readonly site?: string | undefined;
    readonly since: string;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const accountId = await resolveAccountId(client);
  const sites = await client.listRumSites(accountId);
  const matchedSite =
    options.site === undefined ? undefined : matchRumSite(sites, options.site);
  const analytics = await client.getRumAnalytics(accountId, {
    siteTag: matchedSite?.siteTag,
    sinceIso: window.sinceIso,
    untilIso: window.untilIso,
  });
  console.log(
    options.json
      ? formatJson({
          accountId,
          site: matchedSite ?? null,
          since: window.sinceIso,
          until: window.untilIso,
          sites,
          ...analytics,
        })
      : formatRumReport(window.label, sites, analytics),
  );
}

export async function dnsCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly since: string;
    readonly rcode?: string | undefined;
    readonly limit: number;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const zone = await client.resolveZone(options.zone);
  const entries = await client.getDnsAnalytics(zone.id, {
    sinceIso: window.sinceIso,
    untilIso: window.untilIso,
    rcode: options.rcode,
    limit: options.limit,
  });
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          rcode: options.rcode ?? null,
          since: window.sinceIso,
          until: window.untilIso,
          entries,
        })
      : formatDnsTable(zone.name, window.label, entries),
  );
}

export async function r2Command(
  client: EdgeClient,
  options: {
    readonly bucket?: string | undefined;
    readonly since: string;
    readonly json: boolean;
    readonly now?: Date | undefined;
  },
): Promise<void> {
  const window = buildTimeWindow(options.since, options.now);
  const accountId = await resolveAccountId(client);
  const analytics = await client.getR2Analytics(accountId, {
    bucketName: options.bucket,
    sinceIso: window.sinceIso,
    untilIso: window.untilIso,
  });
  console.log(
    options.json
      ? formatJson({
          accountId,
          bucket: options.bucket ?? null,
          since: window.sinceIso,
          until: window.untilIso,
          ...analytics,
        })
      : formatR2Report(window.label, analytics),
  );
}

export async function speedCommand(
  client: EdgeClient,
  options: {
    readonly zone: string;
    readonly json: boolean;
  },
): Promise<void> {
  const zone = await client.resolveZone(options.zone);
  const pages = await client.getSpeedObservatory(zone.id);
  console.log(
    options.json
      ? formatJson({
          zone: zone.name,
          zoneId: zone.id,
          pages,
        })
      : formatSpeedTable(zone.name, pages),
  );
}
