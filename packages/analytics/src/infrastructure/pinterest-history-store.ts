import { randomUUID } from "node:crypto";
import type { Pool } from "pg";
import { z } from "zod";
import {
  createPinterestHistorySnapshot,
  createPinterestCampaignSnapshot,
  validatePinterestHistoryWindow,
  type PinterestHistorySnapshot,
} from "#domain/pinterest-history-snapshot.ts";

const SOURCE = "posthog:549883:pinterestads.campaign_analytics";

type ArchiveInput = {
  readonly start: string;
  readonly end: string;
  readonly snapshot: PinterestHistorySnapshot;
  readonly campaigns: PinterestHistorySnapshot;
};

function validateArchive(input: ArchiveInput): {
  readonly snapshot: PinterestHistorySnapshot;
  readonly campaigns: PinterestHistorySnapshot;
} {
  const options = input;
  validatePinterestHistoryWindow(options.start, options.end);
  const snapshot = createPinterestHistorySnapshot({
    columns: options.snapshot.columns,
    columnTypes: options.snapshot.columnTypes,
    rows: options.snapshot.rows,
    expectedCount: options.snapshot.rowCount,
  });
  if (snapshot.contentSha256 !== options.snapshot.contentSha256) {
    throw new Error("Pinterest snapshot digest mismatch");
  }
  const campaigns = createPinterestCampaignSnapshot({
    columns: options.campaigns.columns,
    columnTypes: options.campaigns.columnTypes,
    rows: options.campaigns.rows,
    expectedCount: options.campaigns.rowCount,
  });
  if (campaigns.contentSha256 !== options.campaigns.contentSha256)
    throw new Error("Pinterest campaign digest mismatch");
  const campaignIndex = snapshot.columns.indexOf("campaign_id");
  const campaignIdIndex = campaigns.columns.indexOf("id");
  const campaignIds = new Set(
    campaigns.rows.map((row) => row[campaignIdIndex]),
  );
  if (snapshot.rows.some((row) => !campaignIds.has(row[campaignIndex]))) {
    throw new Error("Pinterest metric references missing campaign");
  }
  const dayIndex = snapshot.columns.indexOf("date");
  if (
    snapshot.rows.some((row) => {
      const day = row[dayIndex];
      return (
        typeof day !== "string" || day < options.start || day >= options.end
      );
    })
  )
    throw new Error("Pinterest archive row outside window");
  return { snapshot, campaigns };
}

/** Insert both observed datasets atomically and verify their readback before commit. */
export async function archivePinterestHistory(
  options: ArchiveInput & {
    readonly pool: Pool;
  },
): Promise<{ readonly id: string; readonly created: boolean }> {
  const { snapshot, campaigns } = validateArchive(options);
  const dayIndex = snapshot.columns.indexOf("date");
  const campaignIndex = snapshot.columns.indexOf("campaign_id");
  const campaignIdIndex = campaigns.columns.indexOf("id");
  const client = await options.pool.connect();
  let failed = false;
  try {
    await client.query("BEGIN");
    const createdId = randomUUID();
    const inserted = await client.query<{ id: string }>(
      `INSERT INTO pinterest_history_snapshots
        (id, source, start_day, end_day, columns, column_types, row_count, content_sha256,
         campaign_columns, campaign_column_types, campaign_count, campaign_sha256)
       VALUES ($1, $2, $3::date, $4::date, $5::jsonb, $6::jsonb, $7, $8, $9::jsonb, $10::jsonb, $11, $12)
       ON CONFLICT (source, start_day, end_day, content_sha256, campaign_sha256) DO NOTHING
       RETURNING id`,
      [
        createdId,
        SOURCE,
        options.start,
        options.end,
        JSON.stringify(snapshot.columns),
        JSON.stringify(snapshot.columnTypes),
        snapshot.rowCount,
        snapshot.contentSha256,
        JSON.stringify(campaigns.columns),
        JSON.stringify(campaigns.columnTypes),
        campaigns.rowCount,
        campaigns.contentSha256,
      ],
    );
    const created = inserted.rows.length === 1;
    const existing = created
      ? inserted
      : await client.query<{ id: string }>(
          `SELECT id FROM pinterest_history_snapshots
       WHERE source = $1 AND start_day = $2::date AND end_day = $3::date AND content_sha256 = $4 AND campaign_sha256 = $5`,
          [
            SOURCE,
            options.start,
            options.end,
            snapshot.contentSha256,
            campaigns.contentSha256,
          ],
        );
    const id = existing.rows[0]?.id;
    if (id === undefined) throw new Error("Pinterest archive manifest missing");
    const manifest = await client.query<{
      columns: unknown;
      column_types: unknown;
      row_count: number;
      campaign_columns: unknown;
      campaign_column_types: unknown;
      campaign_count: number;
    }>(
      `SELECT "columns", column_types, row_count, campaign_columns, campaign_column_types, campaign_count FROM pinterest_history_snapshots WHERE id = $1`,
      [id],
    );
    if (
      manifest.rows[0]?.row_count !== snapshot.rowCount ||
      JSON.stringify(manifest.rows[0].columns) !==
        JSON.stringify(snapshot.columns) ||
      JSON.stringify(manifest.rows[0].column_types) !==
        JSON.stringify(snapshot.columnTypes) ||
      manifest.rows[0].campaign_count !== campaigns.rowCount ||
      JSON.stringify(manifest.rows[0].campaign_columns) !==
        JSON.stringify(campaigns.columns) ||
      JSON.stringify(manifest.rows[0].campaign_column_types) !==
        JSON.stringify(campaigns.columnTypes)
    ) {
      throw new Error("Pinterest archive manifest mismatch");
    }
    if (created) {
      for (const row of snapshot.rows) {
        await client.query(
          `INSERT INTO pinterest_history_rows (snapshot_id, day, campaign_id, "values")
           VALUES ($1, $2::date, $3, $4::jsonb)`,
          [id, row[dayIndex], row[campaignIndex], JSON.stringify(row)],
        );
      }
      for (const row of campaigns.rows) {
        await client.query(
          `INSERT INTO pinterest_history_campaigns (snapshot_id, campaign_id, "values") VALUES ($1, $2, $3::jsonb)`,
          [id, row[campaignIdIndex], JSON.stringify(row)],
        );
      }
    }
    const stored = await client.query<{ values: unknown }>(
      `SELECT "values" FROM pinterest_history_rows WHERE snapshot_id = $1 ORDER BY day, campaign_id`,
      [id],
    );
    const StoredRowSchema = z.array(z.union([z.string(), z.null()]));
    const rows = stored.rows.map(({ values }) => StoredRowSchema.parse(values));
    const readback = createPinterestHistorySnapshot({
      columns: snapshot.columns,
      columnTypes: snapshot.columnTypes,
      rows,
      expectedCount: snapshot.rowCount,
    });
    if (readback.contentSha256 !== snapshot.contentSha256)
      throw new Error("Pinterest archive readback mismatch");
    const storedCampaigns = await client.query<{ values: unknown }>(
      `SELECT "values" FROM pinterest_history_campaigns WHERE snapshot_id = $1 ORDER BY campaign_id`,
      [id],
    );
    const campaignReadback = createPinterestCampaignSnapshot({
      columns: campaigns.columns,
      columnTypes: campaigns.columnTypes,
      rows: storedCampaigns.rows.map(({ values }) =>
        StoredRowSchema.parse(values),
      ),
      expectedCount: campaigns.rowCount,
    });
    if (campaignReadback.contentSha256 !== campaigns.contentSha256)
      throw new Error("Pinterest campaign readback mismatch");
    await client.query("COMMIT");
    return { id, created };
  } catch (error) {
    failed = true;
    await client.query("ROLLBACK");
    throw error;
  } finally {
    client.release(failed);
  }
}
