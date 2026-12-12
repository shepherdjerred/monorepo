import { Pool } from "pg";
import {
  createPinterestHistoryQuery,
  readStablePinterestCampaigns,
  readStablePinterestHistory,
} from "./pinterest-history-source.ts";
import { archivePinterestHistory } from "./pinterest-history-store.ts";

type Options = {
  readonly start: string;
  readonly end: string;
  readonly apply: boolean;
};

export function parsePinterestHistoryArgs(args: readonly string[]): Options {
  let start: string | undefined;
  let end: string | undefined;
  let apply = false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--apply" && !apply) {
      apply = true;
    } else if (
      arg === "--start" &&
      start === undefined &&
      args[i + 1] !== undefined
    ) {
      start = args[++i];
    } else if (
      arg === "--end" &&
      end === undefined &&
      args[i + 1] !== undefined
    ) {
      end = args[++i];
    } else {
      throw new Error("expected --start YYYY-MM-DD --end YYYY-MM-DD [--apply]");
    }
  }
  if (start === undefined || end === undefined)
    throw new Error("start and end are required");
  return { start, end, apply };
}

if (import.meta.main) {
  if (Bun.argv.length === 3 && Bun.argv[2] === "--help") {
    process.stdout.write(
      "Usage: bun run --cwd packages/analytics archive:pinterest-history --start YYYY-MM-DD --end YYYY-MM-DD [--apply]\n",
    );
    process.exit(0);
  }
  const options = parsePinterestHistoryArgs(Bun.argv.slice(2));
  const apiKey = Bun.env["POSTHOG_CLI_API_KEY"];
  if (apiKey === undefined || apiKey.trim() === "")
    throw new Error("POSTHOG_CLI_API_KEY is required");
  const databaseUrl = Bun.env["DATABASE_URL"];
  if (
    options.apply &&
    (databaseUrl === undefined || databaseUrl.trim() === "")
  ) {
    throw new Error("DATABASE_URL is required with --apply");
  }
  const query = createPinterestHistoryQuery({ apiKey, projectId: 549_883 });
  const snapshot = await readStablePinterestHistory({
    query,
    start: options.start,
    end: options.end,
  });
  const campaigns = await readStablePinterestCampaigns(query);
  const ids = new Set(
    campaigns.rows.map((row) => row[campaigns.columns.indexOf("id")]),
  );
  const metricCampaignIndex = snapshot.columns.indexOf("campaign_id");
  if (snapshot.rows.some((row) => !ids.has(row[metricCampaignIndex])))
    throw new Error("Pinterest metric references missing campaign");
  let archive: { readonly id: string; readonly created: boolean } | null = null;
  if (options.apply && databaseUrl !== undefined) {
    const pool = new Pool({ connectionString: databaseUrl, max: 1 });
    try {
      archive = await archivePinterestHistory({
        pool,
        ...options,
        snapshot,
        campaigns,
      });
    } finally {
      await pool.end();
    }
  }
  process.stdout.write(
    `${JSON.stringify({ start: options.start, end: options.end, rowCount: snapshot.rowCount, contentSha256: snapshot.contentSha256, campaignCount: campaigns.rowCount, campaignSha256: campaigns.contentSha256, sourceStableReads: 2, sourceTransaction: false, archive })}\n`,
  );
}
