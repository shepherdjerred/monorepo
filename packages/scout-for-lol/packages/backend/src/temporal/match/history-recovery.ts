import { RiotMatchIdSchema } from "@scout-for-lol/domain/identity/brands.ts";
import { prisma } from "#src/database/index.ts";
import { admitMatchEvidence } from "#src/evidence/admission.ts";
import { evidenceRecoveryEnabled } from "#src/evidence/recovery-gate.ts";
import { resolveCanonicalMatch } from "#src/evidence/matches.ts";
import { resolveMatchTimeline } from "#src/evidence/timelines.ts";
import { resolveScoutObservedMatchContext } from "./match-context.ts";
import {
  archiveMatchArtifacts,
  commitMatchObservation,
} from "./match-archive.ts";
import { renderMatchNotificationArtifact } from "#src/temporal/notification-lane/notification-render.ts";
import type { RiotMatchId } from "@scout-for-lol/domain/identity/brands.ts";
import { reconcileScoreboardReport } from "./scoreboard-recovery.ts";
import type { ArtifactResolution } from "@scout-for-lol/domain/artifacts/resolution.ts";
import { TIMELINE_RECOVERY_WINDOW_MS } from "@scout-for-lol/domain/match-processing/eligibility.ts";
import {
  completeMatchOf,
  isArenaQueueOrMode,
  matchCoverageOf,
  type CanonicalMatch,
  type RawMatch,
  type RawTimeline,
} from "@scout-for-lol/data";
import type { EvidenceResolution } from "#src/evidence/source-read.ts";
import { gameResultFromMatch } from "#src/scout-client/canonical/riot-result.ts";
import { runBoundedClaimBatch } from "#src/lib/bounded-claim-batch.ts";
import type { RiotSourceAbsence } from "#src/league/api/client/errors.ts";

/** Give-up bound separating Riot's "not yet published" 404 from "never published". */
export const RIOT_NOT_FOUND_ABANDON_AFTER_MS = 7 * 24 * 60 * 60 * 1000;

type AttemptClock = {
  now: Date;
  evidenceReadAt: Date;
};

const NOT_ABANDONED = {
  recoveryAbandonedAt: null,
  recoveryAbandonedReason: null,
} as const;

/**
 * Stop recovering an artifact Riot definitively refuses once every other
 * source has been read empty. A 403 (withheld game) is terminal after the
 * same window processing gives any source before it pins a missing timeline.
 * A 404 can mean Match-V5 has not published the game yet, so it retries until
 * `RIOT_NOT_FOUND_ABANDON_AFTER_MS`. Both windows start at admission
 * (`createdAt`): the row Scout began acting on, unlike a legacy
 * `firstDiscoveredAt` or a `completedAt` a refused match never gets from Riot.
 * Outages and timeouts carry no absence and stay retryable. Each attempt
 * restates the decision, so a reopened row that now resolves clears it.
 */
function abandonment(
  admission: { createdAt: Date },
  artifact: "match" | "timeline",
  absence: RiotSourceAbsence | undefined,
  { now, evidenceReadAt }: AttemptClock,
): {
  recoveryAbandonedAt: Date | null;
  recoveryAbandonedReason: string | null;
} {
  if (absence === undefined) return NOT_ABANDONED;
  const window =
    absence === "forbidden"
      ? TIMELINE_RECOVERY_WINDOW_MS
      : RIOT_NOT_FOUND_ABANDON_AFTER_MS;
  if (now.getTime() - admission.createdAt.getTime() < window)
    return NOT_ABANDONED;
  return {
    // Wall-clock watermark taken before this attempt read any evidence, not
    // `now`: client evidence received during the attempt compares newer and
    // reopens the row instead of being skipped unexamined.
    recoveryAbandonedAt: evidenceReadAt,
    recoveryAbandonedReason: `riot_${artifact}_${absence}`,
  };
}

/** Riot refused the match itself, so no later stage can run. */
function matchAbandonment(
  admission: { createdAt: Date },
  match: EvidenceResolution<CanonicalMatch>,
  clock: AttemptClock,
) {
  return match.kind === "unavailable"
    ? abandonment(admission, "match", match.definitiveAbsence, clock)
    : NOT_ABANDONED;
}

/**
 * The timeline must be the only open work: a FULL row's report belongs to
 * live processing, a HISTORY_ONLY row's to this loop. Arena skips Riot's
 * timeline read (`isArenaQueueOrMode`), so once client evidence is also absent
 * and the report is settled, abandon immediately rather than retrying forever;
 * later client `post_game` evidence still reopens the row.
 */
function timelineAbandonment(
  admission: { createdAt: Date; policy: string },
  settled: {
    readonly match: RawMatch;
    readonly timeline: EvidenceResolution<RawTimeline>;
    readonly reportComplete: boolean;
  },
  clock: AttemptClock,
) {
  const { match, timeline, reportComplete } = settled;
  if (
    !(reportComplete || admission.policy === "FULL") ||
    timeline.kind !== "unavailable"
  ) {
    return NOT_ABANDONED;
  }
  if (isArenaQueueOrMode(match.info.queueId, match.info.gameMode)) {
    return {
      recoveryAbandonedAt: clock.evidenceReadAt,
      recoveryAbandonedReason: "arena_timeline_unavailable",
    };
  }
  return abandonment(admission, "timeline", timeline.definitiveAbsence, clock);
}

/**
 * A game frozen as an end-of-game or history record has no timeline Scout
 * stores and never will, so once its report is settled there is nothing left
 * to recover. Abandoned at once rather than after Riot's windows: no source
 * can answer. New client evidence still reopens the row, exactly as for any
 * abandonment.
 */
function partialRecordAbandonment(
  admission: { policy: string },
  record: "end_of_game_record" | "history_record",
  reportComplete: boolean,
  { evidenceReadAt }: AttemptClock,
) {
  return reportComplete || admission.policy === "FULL"
    ? {
        recoveryAbandonedAt: evidenceReadAt,
        recoveryAbandonedReason: record,
      }
    : NOT_ABANDONED;
}

/**
 * The timeline history recovery can still find for a complete match, or
 * `null` for an end-of-game record, which has none to find.
 */
async function historyTimeline(
  matchId: RiotMatchId,
  context: Awaited<ReturnType<typeof resolveScoutObservedMatchContext>>,
): Promise<EvidenceResolution<RawTimeline> | null> {
  const complete = completeMatchOf(context.matchData);
  if (complete === null) return null;
  const timeline = await resolveMatchTimeline({
    match: complete,
    players: context.trackedPlayers,
    persistence: "required_if_available",
    purpose: "history",
  });
  if (timeline.kind === "conflict")
    throw new Error(`Conflicting history timeline evidence for ${matchId}`);
  return timeline;
}

/** What one attempt settled about the timeline, as the admission records it. */
function timelineOutcome(
  admission: { createdAt: Date; policy: string },
  settled: {
    readonly match: CanonicalMatch;
    readonly timeline: EvidenceResolution<RawTimeline> | null;
    readonly reportComplete: boolean;
  },
  clock: AttemptClock,
) {
  const { match, timeline, reportComplete } = settled;
  const complete = completeMatchOf(match);
  return {
    historyTimelineRecovered: timeline?.kind === "available",
    ...(timeline === null || complete === null
      ? partialRecordAbandonment(
          admission,
          matchCoverageOf(match.metadata) === "history"
            ? "history_record"
            : "end_of_game_record",
          reportComplete,
          clock,
        )
      : timelineAbandonment(
          admission,
          { match: complete, timeline, reportComplete },
          clock,
        )),
  };
}

async function ensureHistoryReport(
  matchId: RiotMatchId,
  policy: string,
  complete: boolean,
  context: Awaited<ReturnType<typeof resolveScoutObservedMatchContext>>,
): Promise<boolean> {
  if (policy !== "HISTORY_ONLY") return complete;
  // A history record is a game nothing witnessed end: it is recorded for
  // history and queries, and gets no report of its own.
  if (matchCoverageOf(context.matchData.metadata) === "history") return true;
  if (context.trackedPlayers.length === 0) return false;
  if (!complete)
    await renderMatchNotificationArtifact({
      riotMatchId: matchId,
      kind: "postmatch",
      postmatchMode: { kind: "historical", rankChanges: new Map() },
    });
  return true;
}

async function recoverReportOnly(
  matchId: RiotMatchId,
  match: ArtifactResolution<CanonicalMatch>,
): Promise<boolean> {
  if (match.kind === "conflict")
    throw new Error(`Conflicting match evidence for ${matchId}`);
  return match.kind === "pending"
    ? false
    : await reconcileScoreboardReport(
        matchId,
        match.kind === "available" ? [gameResultFromMatch(match.value)] : [],
      );
}

/** Reconcile missing artifacts; live report eligibility never implies full-match effect coverage. */
export async function reconcileMatchHistory(now = new Date()): Promise<number> {
  if (!evidenceRecoveryEnabled()) return 0;
  // Adopt old silent FULL rows through the same audited admission boundary.
  const legacy = await prisma.$queryRaw<
    { riotMatchId: string; observedAt: Date }[]
  >`
    SELECT o."riotMatchId", o."observedAt"
    FROM "MatchObservation" o LEFT JOIN "MatchEvidenceAdmission" a USING ("riotMatchId")
    WHERE a."riotMatchId" IS NULL AND o."deliveryMode" = 'silent-backfill'
      AND o."pipelineOwner" = 'TEMPORAL_V2'
    ORDER BY o."observedAt", o."riotMatchId" LIMIT 50`;
  for (const row of legacy)
    await admitMatchEvidence({
      matchId: RiotMatchIdSchema.parse(row.riotMatchId),
      completedAt: null,
      discoveredAt: row.observedAt,
      historical: true,
    });
  // An abandoned row is due again only when client evidence for its match
  // arrived or was accepted after the decision; re-abandoning moves the
  // timestamp past that evidence, so an unusable upload is evaluated once.
  const rows = await prisma.$queryRaw<{ riotMatchId: RiotMatchId }[]>`
    SELECT a."riotMatchId" FROM "MatchEvidenceAdmission" a
    WHERE a."recoveryNextAttemptAt" <= ${now} AND (
      a."recoveryAbandonedAt" IS NULL OR EXISTS (
        SELECT 1 FROM "ScoutClientObservation" c
        LEFT JOIN "ScoutClientObservationRevalidation" r USING ("observationId")
        WHERE c.kind = 'post_game' AND c.disposition = 'ACCEPTED'
          AND c."gameId" = substr(a."riotMatchId", strpos(a."riotMatchId", '_') + 1)
          AND lower(c."platformId") = lower(split_part(a."riotMatchId", '_', 1))
          AND GREATEST(c."receivedAt", r."validatedAt") > a."recoveryAbandonedAt")) AND (
      (a.policy = 'HISTORY_ONLY' AND (NOT a."historyReportComplete" OR NOT a."historyTimelineRecovered")) OR
      (a.policy = 'FULL' AND a."timelineMissing" AND NOT a."historyTimelineRecovered") OR
      (NOT a."historyReportComplete" AND
        NOT EXISTS (SELECT 1 FROM "MatchObservation" o WHERE o."riotMatchId" = a."riotMatchId") AND
        (EXISTS (SELECT 1 FROM "MatchResultEvidence" e WHERE e."riotMatchId" = a."riotMatchId") OR
         EXISTS (SELECT 1 FROM "MatchReportSnapshot" s WHERE s."riotMatchId" = a."riotMatchId"))))
    ORDER BY a."recoveryNextAttemptAt", a."riotMatchId" LIMIT 2`;
  return await runBoundedClaimBatch({
    items: rows,
    concurrency: 1,
    claim: async (item, claimId) => {
      const claimed = await prisma.matchEvidenceAdmission.updateMany({
        where: {
          riotMatchId: item.riotMatchId,
          recoveryNextAttemptAt: { lte: now },
        },
        data: {
          recoveryClaimId: claimId,
          recoveryNextAttemptAt: new Date(Date.now() + 5 * 60_000),
        },
      });
      return claimed.count > 0;
    },
    process: async (item, claimId) => {
      // Taken before any evidence read so uploads arriving mid-attempt reopen.
      const clock = { now, evidenceReadAt: new Date() };
      const matchId = RiotMatchIdSchema.parse(item.riotMatchId);
      const admission = await prisma.matchEvidenceAdmission.findUniqueOrThrow({
        where: { riotMatchId: matchId },
      });
      // Either coverage: a game frozen as an end-of-game record is a settled
      // canonical match, not a complete one that is still unavailable.
      const match = await resolveCanonicalMatch(matchId);
      if (
        match.kind !== "available" ||
        (admission.policy === "FULL" &&
          (await prisma.matchObservation.findUnique({
            where: { riotMatchId: matchId },
            select: { riotMatchId: true },
          })) === null)
      ) {
        // A result admission does not establish the full pipeline's observed
        // roster. Recover its report without entering observed-only readers.
        const reportComplete = await recoverReportOnly(matchId, match);
        await prisma.matchEvidenceAdmission.updateMany({
          where: { riotMatchId: matchId, recoveryClaimId: claimId },
          data: {
            recoveryClaimId: null,
            historyReportComplete: reportComplete,
            recoveryError: null,
            ...matchAbandonment(admission, match, clock),
          },
        });
        return 1;
      }
      await prisma.matchEvidenceAdmission.updateMany({
        where: { riotMatchId: matchId, completedAt: null },
        data: { completedAt: new Date(match.value.info.gameEndTimestamp) },
      });
      if (admission.policy === "HISTORY_ONLY") {
        await archiveMatchArtifacts({ riotMatchId: matchId });
        await commitMatchObservation({
          riotMatchId: matchId,
          deliveryMode: "silent-backfill",
        });
        // The existing pipeline reconciliation scans raw-archive receipts
        // without filtering processing policy. It starts the lake projection
        // on the lake queue, which owns the staging volume; this worker never
        // writes match staging files on its own volume.
      }
      const context = await resolveScoutObservedMatchContext(matchId);
      const timeline = await historyTimeline(matchId, context);
      const reportComplete = await ensureHistoryReport(
        matchId,
        admission.policy,
        admission.historyReportComplete,
        context,
      );
      await prisma.matchEvidenceAdmission.updateMany({
        where: { riotMatchId: matchId, recoveryClaimId: claimId },
        data: {
          historyReportComplete: reportComplete,
          recoveryClaimId: null,
          recoveryError: null,
          ...timelineOutcome(
            admission,
            { match: context.matchData, timeline, reportComplete },
            clock,
          ),
        },
      });
      return 1;
    },
    onError: async (item, claimId) => {
      await prisma.matchEvidenceAdmission.updateMany({
        where: { riotMatchId: item.riotMatchId, recoveryClaimId: claimId },
        data: {
          recoveryClaimId: null,
          recoveryError:
            "History recovery failed; durable work remains pending",
        },
      });
    },
    failureMessage: "Historical evidence remains retryable",
  });
}
