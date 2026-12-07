import { heartbeatWhile } from "#src/temporal/activity-runtime.ts";
import type { ScoutMatchActivities } from "#src/temporal/match/match-activity-surface.ts";
import { Context } from "@temporalio/activity";

export function createScoutMatchActivities(): ScoutMatchActivities {
  return {
    queueHistoryMatch: async (input) => {
      const { admitMatchEvidence } = await import("#src/evidence/admission.ts");
      await admitMatchEvidence({
        matchId: input.riotMatchId,
        completedAt: input.gameEndTimestamp,
        historical: true,
      });
    },
    prepareMatchEvidence: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "preparing-match-evidence" },
        async () => {
          const { prepareMatchEvidence } =
            await import("#src/temporal/match/match-evidence.ts");
          return await prepareMatchEvidence(input);
        },
      ),
    discoverPostMatchIds: async () =>
      await heartbeatWhile(
        { phase: "discovering-post-match-v2" },
        async (_updateDetails, signal) => {
          const { discoverPostMatchIds } =
            await import("#src/temporal/match/match-reads.ts");
          // The poll claim is identified by an instant, and the FIRST-scheduled
          // timestamp is the one instant every attempt of this Activity agrees
          // on. An attempt that claimed the poll and then died therefore leaves
          // a claim its own retry re-acquires, rather than one the retry reads
          // as another run's and skips for — which would strand the poll until
          // the staleness bound with no run left to close it.
          return await discoverPostMatchIds({
            claimAt: new Date(Context.current().info.scheduledTimestampMs),
            signal,
          });
        },
      ),
    readMatchPipelineState: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "reading-pipeline-state-v2" },
        async () => {
          const { readMatchPipelineState } =
            await import("#src/temporal/match/match-reads.ts");
          return await readMatchPipelineState(input);
        },
      ),
    readLegacyMatchCompletionV2: async (input) =>
      await heartbeatWhile(
        {
          riotMatchId: input.riotMatchId,
          phase: "reading-legacy-match-completion-v2",
        },
        async () => {
          const { readLegacyMatchCompletion } =
            await import("#src/temporal/match/legacy-completion.ts");
          return await readLegacyMatchCompletion(input);
        },
      ),
    archiveMatchArtifacts: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "archiving-match-v2" },
        async () => {
          const { archiveMatchArtifacts } =
            await import("#src/temporal/match/match-archive.ts");
          return await archiveMatchArtifacts(input);
        },
      ),
    commitMatchObservation: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "observing-match-v2" },
        async () => {
          const { commitMatchObservation } =
            await import("#src/temporal/match/match-archive.ts");
          return await commitMatchObservation(input);
        },
      ),
    settleMatchMarkets: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "settling-match-v2" },
        async () => {
          const { settleMatchDares } =
            await import("#src/temporal/match/match-effects.ts");
          return await settleMatchDares(input);
        },
      ),
    applyMatchProgression: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "progressing-match-v2" },
        async () => {
          const { applyMatchProgression } =
            await import("#src/temporal/match/match-effects.ts");
          return await applyMatchProgression(input);
        },
      ),
    finalizeTournamentResult: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "finalizing-tournament-v2" },
        async () => {
          const { finalizeTournamentResult } =
            await import("#src/temporal/match/match-tournament.ts");
          return await finalizeTournamentResult(input);
        },
      ),
    recordMatchReceipts: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "receipting-match-v2" },
        async () => {
          const { recordMatchReceipts } =
            await import("#src/temporal/match/match-commits.ts");
          return await recordMatchReceipts(input);
        },
      ),
    recordClientMatchTerminal: async (input) =>
      await heartbeatWhile(
        {
          riotMatchId: input.riotMatchId,
          phase: "receipting-client-match-terminal-v2",
        },
        async () => {
          const { recordClientMatchTerminal } =
            await import("#src/temporal/match/match-commits.ts");
          return await recordClientMatchTerminal(input);
        },
      ),
    advanceMatchCursor: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "advancing-cursors-v2" },
        async () => {
          const { advanceMatchCursor } =
            await import("#src/temporal/match/match-commits.ts");
          return await advanceMatchCursor(input);
        },
      ),
    mintPostmatchNotificationIntents: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "minting-report-intents-v2" },
        async () => {
          const { mintPostmatchNotificationIntents } =
            await import("#src/temporal/match/match-effects.ts");
          return await mintPostmatchNotificationIntents(input);
        },
      ),
    planMatchFanOut: async (input) =>
      await heartbeatWhile(
        { riotMatchId: input.riotMatchId, phase: "planning-fan-out-v2" },
        async () => {
          const { planMatchFanOut } =
            await import("#src/temporal/match/match-reads.ts");
          return await planMatchFanOut(input);
        },
      ),
  };
}
