import {
  botsCommand,
  dnsCommand,
  hostsCommand,
  pathsCommand,
  r2Command,
  rumCommand,
  speedCommand,
  statusesCommand,
  summaryCommand,
  zonesCommand,
} from "#commands/edge/index.ts";
import { parseEdgeInvocation } from "#commands/edge/parse.ts";
import type { ParsedEdgeInvocation } from "#commands/edge/parse.ts";
import { requireEnv } from "#lib/config.ts";
import { resolveCredentials } from "#lib/credentials.ts";
import { EdgeClient } from "@shepherdjerred/ops-clients/web-insights/edge-client.ts";

const HELP_TEXT = `
toolkit edge - Cloudflare edge analytics & telemetry

Subcommands:
  zones                                List Cloudflare zones
  summary --zone <domain>              Daily HTTP traffic rollup (--since 7d|30d)
  hosts --zone <domain>                Top requested hostnames (--since 24h|7d, --limit 25)
  paths --zone <domain>                Top request paths (--host, --status 4xx|5xx|404|530, --since 24h, --limit 25)
  statuses --zone <domain>             HTTP status and cache status breakdown (--host, --since 24h)
  bots --zone <domain>                 Bot & AI crawler traffic (--host, --category ai-search|ai-training|search|all, --paths, --settings, --since 24h, --limit 50)
  rum                                  Cloudflare RUM / Web Analytics & Core Web Vitals (--site <host-or-tag>, --since 24h|7d)
  dns --zone <domain>                  DNS query analytics (--rcode NXDOMAIN|SERVFAIL|NOERROR, --since 24h|7d, --limit 25)
  r2                                   R2 storage, operations, and bandwidth telemetry (--bucket <name>, --since 24h|7d)
  speed --zone <domain>                Speed Observatory page test scores

Common options:
  --json                               Output structured JSON
  --help, -h                           Print this help

Environment:
  CF_API_TOKEN                         Cloudflare API token (resolved lazily via toolkit credentials)
  CLOUDFLARE_ACCOUNT_ID                Optional account ID override for rum/r2 (otherwise inferred from zones)
`;

export type EdgeDispatchDeps = {
  readonly resolveClient?: () => Promise<EdgeClient>;
  readonly now?: Date;
};

function isHelpRequested(subcommand: string, args: readonly string[]): boolean {
  return (
    subcommand.length === 0 ||
    subcommand === "--help" ||
    subcommand === "-h" ||
    args.includes("--help") ||
    args.includes("-h")
  );
}

async function resolveDefaultClient(): Promise<EdgeClient> {
  await resolveCredentials(["CF_API_TOKEN"]);
  const token = requireEnv("CF_API_TOKEN", "Cloudflare API token");
  return new EdgeClient({ token });
}

async function executeInvocation(
  invocation: ParsedEdgeInvocation,
  client: EdgeClient,
  now: Date | undefined,
): Promise<void> {
  switch (invocation.kind) {
    case "zones":
      await zonesCommand(client, { json: invocation.json });
      return;
    case "summary":
      await summaryCommand(client, {
        zone: invocation.zone,
        since: invocation.since,
        json: invocation.json,
        now,
      });
      return;
    case "hosts":
      await hostsCommand(client, {
        zone: invocation.zone,
        since: invocation.since,
        limit: invocation.limit,
        json: invocation.json,
        now,
      });
      return;
    case "paths":
      await pathsCommand(client, {
        zone: invocation.zone,
        host: invocation.host,
        since: invocation.since,
        status: invocation.status,
        limit: invocation.limit,
        json: invocation.json,
        now,
      });
      return;
    case "statuses":
      await statusesCommand(client, {
        zone: invocation.zone,
        host: invocation.host,
        since: invocation.since,
        json: invocation.json,
        now,
      });
      return;
    case "bots":
      await botsCommand(client, {
        zone: invocation.zone,
        host: invocation.host,
        since: invocation.since,
        category: invocation.category,
        includePaths: invocation.includePaths,
        includeSettings: invocation.includeSettings,
        limit: invocation.limit,
        json: invocation.json,
        now,
      });
      return;
    case "rum":
      await rumCommand(client, {
        site: invocation.site,
        since: invocation.since,
        json: invocation.json,
        now,
      });
      return;
    case "dns":
      await dnsCommand(client, {
        zone: invocation.zone,
        since: invocation.since,
        rcode: invocation.rcode,
        limit: invocation.limit,
        json: invocation.json,
        now,
      });
      return;
    case "r2":
      await r2Command(client, {
        bucket: invocation.bucket,
        since: invocation.since,
        json: invocation.json,
        now,
      });
      return;
    case "speed":
      await speedCommand(client, {
        zone: invocation.zone,
        json: invocation.json,
      });
      return;
  }
}

export async function dispatchEdgeSubcommand(
  subcommand: string | undefined,
  args: string[],
  deps?: EdgeDispatchDeps,
): Promise<void> {
  if (subcommand === undefined || isHelpRequested(subcommand, args)) {
    console.log(HELP_TEXT.trim());
    return;
  }

  // Parse and validate arguments BEFORE resolving credentials lazily.
  const invocation = parseEdgeInvocation(subcommand, args);
  const client = await (deps?.resolveClient ?? resolveDefaultClient)();
  await executeInvocation(invocation, client, deps?.now);
}

export async function handleEdgeCommand(
  subcommand: string | undefined,
  args: string[],
): Promise<void> {
  try {
    await dispatchEdgeSubcommand(subcommand, args);
  } catch (error) {
    const message =
      error instanceof Error ? error.message : "Unknown error occurred";
    console.error(`Error: ${message}`);
    process.exit(1);
  }
}
