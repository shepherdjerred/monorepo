import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import type { GameResult } from "@scout-for-lol/domain/artifacts/game-result.ts";
import { gameResultTimestamp } from "@scout-for-lol/domain/artifacts/game-result.ts";
import { prisma } from "#src/database/index.ts";
import { registeredResultPuuids } from "#src/evidence/result-accounts.ts";
import { resolveResultEvidence } from "#src/evidence/results.ts";
import {
  freezeReportScoreboard,
  readReportScoreboard,
} from "#src/evidence/report-scoreboard.ts";
import { isScoreboardReportable } from "#src/league/tasks/postmatch/scoreboard-report.ts";
import { mintPostmatchIntents } from "#src/temporal/notification/match-intents.ts";
import { clientEvidenceReadyAt } from "#src/evidence/source-grace.ts";

/** Freeze report-ready evidence and mint ordinary intents for live delivery. */
export async function reconcileScoreboardReport(
  matchId: RiotMatchId,
  candidates: readonly GameResult[] = [],
): Promise<boolean> {
  let snapshot = await readReportScoreboard(matchId);
  if (snapshot === null) {
    const resolution = await resolveResultEvidence(matchId, candidates);
    if (resolution.kind !== "available") return false;
    const admission = await prisma.matchEvidenceAdmission.findUniqueOrThrow({
      where: { riotMatchId: matchId },
    });
    if (
      resolution.value.source === "SCOUT_CLIENT" &&
      Date.now() <
        clientEvidenceReadyAt(
          resolution.value,
          admission.firstDiscoveredAt,
        ).getTime()
    )
      return false;
    const trackedPuuids = await registeredResultPuuids(resolution.value);
    if (!isScoreboardReportable(resolution.value, trackedPuuids)) return false;
    snapshot = await freezeReportScoreboard(matchId, resolution.value);
  }
  if (snapshot === null) return false;
  const row = await prisma.matchReportSnapshot.findUniqueOrThrow({
    where: { riotMatchId: matchId },
  });
  if (row.completedAt !== null) return true;
  const summary = await mintPostmatchIntents(prisma, {
    matchId,
    puuids: snapshot.trackedPuuids,
    queue: snapshot.result,
    gameCreation: gameResultTimestamp(snapshot.result),
    createdAt: new Date(),
  });
  if (summary.conflicts > 0)
    throw new Error(`Conflicting report intents for ${matchId}`);
  await prisma.matchReportSnapshot.update({
    where: { riotMatchId: matchId },
    data: { completedAt: new Date() },
  });
  return true;
}
