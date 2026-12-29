import { z } from "zod";
import { reviewReasons } from "#automation/notifications/intervention-policy.ts";
import { startableKinds } from "#automation/store.ts";
import type { Database } from "#infrastructure/database.ts";

/**
 * How many jobs wait for the owner. Old attempts stay in the table for good, so
 * only the newest of its kind for a title counts, and a retired kind never does:
 * nothing can run it again.
 */
export async function countOwnerReviews(database: Database): Promise<number> {
  const [row] = z.tuple([z.object({ count: z.int() })]).parse(
    await database.$queryRaw`
      WITH waiting AS MATERIALIZED (
        SELECT id, kind, "targetId", "createdAt" FROM "Operation"
        WHERE kind = ANY(${startableKinds}::text[]) AND (status = 'failed' OR (
          status = 'reconciling' AND result ->> 'reason' = ANY(${reviewReasons}::text[])
        ))
      )
      SELECT COUNT(*)::int AS count FROM waiting w
      WHERE NOT EXISTS (
        SELECT 1 FROM "Operation" newer
        WHERE newer.kind = w.kind AND newer."targetId" = w."targetId"
          AND (newer."createdAt", newer.id) > (w."createdAt", w.id)
      )
      AND (
        w.kind NOT IN ('acquire_subtitles', 'install_subtitle')
        OR EXISTS (
          SELECT 1 FROM "LibraryAsset" a
          JOIN "AssetCoverage" c ON c."assetId" = a.id
          WHERE a.id = w."targetId"
            AND a.state = 'published'
            AND a.owned = true
            AND c.current = true
        )
      )
    `,
  );
  return row.count;
}
