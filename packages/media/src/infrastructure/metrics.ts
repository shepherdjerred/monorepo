import { z } from "zod";
import {
  PLAYBACK_HOLD_REASONS,
  PLAYBACK_HOLD_RESET_KIND,
  parsePlaybackHoldStartedAt,
  playbackHoldDurationSeconds,
} from "#domain/household/playback.ts";
import type { Database } from "./database.ts";
import { countOwnerReviews } from "./system/owner-review.ts";
import { visibilityMetrics } from "./visibility/metrics.ts";
import { readCapacityView } from "./capacity/read.ts";
import { renderCapacityMetrics } from "./capacity/metrics.ts";

async function playbackHoldMetrics(
  database: Database,
  now: Date,
): Promise<{ holdSeconds: number; resetLines: string }> {
  const [collectors, resetRows] = await Promise.all([
    database.playbackCollector.findMany({
      where: { collectionStartedAt: { not: null } },
      select: {
        serverMachineId: true,
        collectionStartedAt: true,
        observedAt: true,
        rejectedAt: true,
        resumedAt: true,
      },
    }),
    database.$queryRaw`
      SELECT COALESCE(payload->>'reason', 'unknown') AS reason, COUNT(*) AS count
      FROM "ApplicationEvent"
      WHERE kind = ${PLAYBACK_HOLD_RESET_KIND}
      GROUP BY 1
    `,
  ]);
  const parsedResets = z
    .array(z.object({ reason: z.string(), count: z.bigint() }))
    .parse(resetRows);
  const resetCounts = new Map(
    parsedResets.map((row) => [row.reason, row.count]),
  );
  const resetLines =
    "# TYPE media_playback_hold_resets_total counter\n" +
    PLAYBACK_HOLD_REASONS.map(
      (reason) =>
        `media_playback_hold_resets_total{reason="${reason}"} ${String(resetCounts.get(reason) ?? 0n)}\n`,
    ).join("");
  if (collectors.length === 0) return { holdSeconds: 0, resetLines };
  const latestRows = z
    .array(
      z.object({
        serverMachineId: z.string().nullable(),
        payload: z.unknown(),
      }),
    )
    .parse(
      await database.$queryRaw`
        SELECT DISTINCT ON (payload->>'serverMachineId')
          payload->>'serverMachineId' AS "serverMachineId",
          payload
        FROM "ApplicationEvent"
        WHERE kind = ${PLAYBACK_HOLD_RESET_KIND}
        ORDER BY payload->>'serverMachineId', "createdAt" DESC, id DESC
      `,
    );
  const byServer = new Map(
    latestRows.flatMap((row) =>
      row.serverMachineId === null
        ? []
        : [[row.serverMachineId, row.payload] as const],
    ),
  );
  const holdSeconds = collectors.reduce((max, collector) => {
    const holdStartedAt = parsePlaybackHoldStartedAt(
      byServer.get(collector.serverMachineId),
      collector.resumedAt,
    );
    return Math.max(
      max,
      playbackHoldDurationSeconds(collector, holdStartedAt, now),
    );
  }, 0);
  return { holdSeconds, resetLines };
}

export async function renderMediaMetrics(
  database: Database,
  samplingEnabled = false,
  now = new Date(),
): Promise<string> {
  const pending = await database.outboxCommand.count({
    where: { dispatchedAt: null },
  });
  // A command can be written long before it is due, so its age starts then.
  const oldest = await database.outboxCommand.findFirst({
    where: { dispatchedAt: null },
    orderBy: { availableAt: "asc" },
    select: { availableAt: true },
  });
  const uncertain = await countOwnerReviews(database);
  const playbackHold = await playbackHoldMetrics(database, now);
  const rows = z
    .array(
      z.object({
        required: z.bigint(),
        observed: z.bigint(),
        oldest: z.date().nullable(),
      }),
    )
    .length(1)
    .parse(
      await database.$queryRaw`
    SELECT COUNT(*) AS required, COUNT(w."userId") FILTER (WHERE w."observedAt" <= CURRENT_TIMESTAMP) AS observed, MIN(w."observedAt") FILTER (WHERE w."observedAt" <= CURRENT_TIMESTAMP) AS oldest
    FROM "MediaRequest" r JOIN "MediaUser" u ON u.id = r."userId"
    JOIN "MediaItem" m ON m.id = r."mediaId"
    LEFT JOIN "WatchState" w ON w."userId" = r."userId" AND w."mediaId" = r."mediaId" AND w.edition = r.edition
    WHERE r.edition = 'default' AND r.active = true AND r.excluded = false AND (r.direct = true OR EXISTS (
      SELECT 1 FROM "RequestCoverage" c JOIN "MediaRequest" root ON root.id=c."rootRequestId"
      WHERE c."requestId"=r.id AND c.edition=r.edition AND root.edition=c.edition AND c.active=true AND root.active=true AND root.excluded=false AND root.direct=true
    )) AND u.role != 'owner' AND m.availability = 'available'
  `,
    );
  const watch = rows[0];
  if (watch === undefined)
    throw new Error("Watch metrics query returned no row");
  const values = {
    media_outbox_pending: pending,
    media_outbox_oldest_age_seconds:
      oldest === null
        ? 0
        : Math.max(0, (now.getTime() - oldest.availableAt.getTime()) / 1000),
    media_operations_reconciling: uncertain,
    media_watch_evidence_required: watch.required > 0n ? 1 : 0,
    media_watch_evidence_oldest_timestamp_seconds:
      watch.required !== watch.observed || watch.oldest === null
        ? 0
        : watch.oldest.getTime() / 1000,
    media_playback_lost_interest_hold_seconds: playbackHold.holdSeconds,
  };
  return (
    Object.entries(values)
      .map(
        ([name, value]) => `# TYPE ${name} gauge\n${name} ${String(value)}\n`,
      )
      .join("") +
    playbackHold.resetLines +
    (await visibilityMetrics(database)) +
    renderCapacityMetrics(await readCapacityView(database, { samplingEnabled }))
  );
}
