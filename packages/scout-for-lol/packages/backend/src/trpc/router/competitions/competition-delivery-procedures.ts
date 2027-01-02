import { z } from "zod";
import { CompetitionIdSchema, DiscordGuildIdSchema } from "@scout-for-lol/data";
import { clearCompetitionAnalysisCache } from "#src/league/competition/analysis.ts";
import { refreshAndCacheLeaderboard } from "#src/league/competition/refresh.ts";
import { loadCachedLeaderboard } from "#src/storage/s3-leaderboard.ts";
import {
  guildMutationProcedure,
  guildProcedure,
} from "#src/trpc/guild-permission.ts";
import {
  asCompetitionBadRequest,
  loadGuildCompetitionOr404,
} from "#src/trpc/router/competitions/competition-router-helpers.ts";

const CompetitionIdInput = z.object({
  guildId: DiscordGuildIdSchema,
  competitionId: CompetitionIdSchema,
});

export const competitionDeliveryProcedures = {
  leaderboard: guildProcedure("competitions", "read")
    .input(CompetitionIdInput)
    .query(async ({ input }) => {
      await loadGuildCompetitionOr404(input.competitionId, input.guildId);
      return loadCachedLeaderboard(input.competitionId);
    }),

  refreshLeaderboard: guildMutationProcedure("competitions", "refresh")
    .input(CompetitionIdInput)
    .mutation(async ({ input }) => {
      const competition = await loadGuildCompetitionOr404(
        input.competitionId,
        input.guildId,
      );
      try {
        const entries = await refreshAndCacheLeaderboard(competition);
        clearCompetitionAnalysisCache();
        return { entries };
      } catch (error) {
        asCompetitionBadRequest(error);
      }
    }),
};
