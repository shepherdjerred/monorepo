import {
  type CompetitionWithCriteria,
  getCompetitionStatus,
} from "@scout-for-lol/data/index.ts";
import { AttachmentBuilder } from "discord.js";
import * as Sentry from "@sentry/bun";
import { prisma } from "#src/database/index.ts";
import { calculateStandings } from "#src/league/competition/leaderboard.ts";
import {
  cachedStandings,
  type RankedLeaderboardEntry,
  type Standings,
} from "#src/league/competition/leaderboard-types.ts";
import { renderCompetitionChartBuffer } from "#src/league/competition/chart-builder.ts";
import { saveCachedLeaderboard } from "#src/storage/s3-leaderboard.ts";
import { saveLeaderboardImage } from "#src/storage/s3-leaderboard-image.ts";
import { createLogger } from "#src/logger.ts";

const logger = createLogger("competition-refresh");

/**
 * Persist a freshly-computed leaderboard to S3: the standings JSON
 * (`current.json` + dated snapshot) and the rendered chart PNG
 * (`current.png` + dated snapshot). Every artifact is best-effort — a cache
 * or render failure is logged and swallowed so it never blocks the caller's
 * own work (the daily Discord post, or the web mutation response).
 *
 * Durable callers require cache writes to succeed and reuse the returned
 * rendered bytes when freezing their announcement. Standings are saved before
 * rendering so trend charts can read the new historical point.
 */
export async function cacheLeaderboardArtifacts(params: {
  competition: CompetitionWithCriteria;
  standings: Standings;
  calculatedAt: Date;
  requireCache?: boolean;
}): Promise<{
  chartAttachment: AttachmentBuilder | null;
  rendered: Awaited<ReturnType<typeof renderCompetitionChartBuffer>>;
}> {
  const { competition, standings, calculatedAt } = params;

  try {
    await saveCachedLeaderboard(
      cachedStandings(competition.id, standings, calculatedAt),
    );
  } catch (error) {
    if (params.requireCache === true) throw error;
    logger.error(
      `[Refresh] ⚠️  Failed to cache leaderboard JSON for competition ${competition.id.toString()}:`,
      error,
    );
    Sentry.captureException(error, {
      tags: {
        source: "refresh-cache-leaderboard-json",
        competitionId: competition.id.toString(),
      },
    });
  }

  let chartAttachment: AttachmentBuilder | null = null;
  let rendered: Awaited<ReturnType<typeof renderCompetitionChartBuffer>> = null;
  try {
    rendered = await renderCompetitionChartBuffer(
      competition,
      standings.entries,
    );
    if (rendered !== null) {
      await saveLeaderboardImage(competition.id, calculatedAt, rendered.data);
      chartAttachment = new AttachmentBuilder(rendered.data, {
        name: `competition-${competition.id.toString()}-${rendered.chartType === "bar" ? "standings" : "trend"}.png`,
      });
    }
  } catch (error) {
    if (params.requireCache === true) throw error;
    logger.error(
      `[Refresh] ⚠️  Failed to render/cache leaderboard chart for competition ${competition.id.toString()}:`,
      error,
    );
    Sentry.captureException(error, {
      tags: {
        source: "refresh-cache-leaderboard-image",
        competitionId: competition.id.toString(),
      },
    });
  }

  return { chartAttachment, rendered };
}

/**
 * Recompute a competition's leaderboard and persist all artifacts to S3.
 *
 * Used by the web "Refresh standings" mutation. The heavy lifting
 * ({@link calculateStandings}) hits the Riot API (for rank criteria) or the
 * DuckDB report lake (for match criteria), so this is an explicit,
 * user-triggered action — never a hot path.
 *
 * @throws if the competition is not ACTIVE (DRAFT has no leaderboard;
 *   ENDED/CANCELLED standings are frozen). Callers should surface this as a
 *   user-facing error.
 */
export async function refreshAndCacheLeaderboard(
  competition: CompetitionWithCriteria,
): Promise<RankedLeaderboardEntry[]> {
  const status = getCompetitionStatus(competition);
  if (status !== "ACTIVE") {
    throw new Error(
      `Cannot refresh standings for a ${status} competition — only ACTIVE competitions recompute.`,
    );
  }

  const standings = await calculateStandings(prisma, competition);
  await cacheLeaderboardArtifacts({
    competition,
    standings,
    calculatedAt: new Date(),
  });
  return standings.entries;
}
