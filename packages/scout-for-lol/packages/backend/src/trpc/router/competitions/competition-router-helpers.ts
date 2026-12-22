import type { DiscordGuildId } from "@scout-for-lol/domain/identity/discord.ts";
import { TRPCError } from "@trpc/server";
import type {
  CompetitionId,
  CompetitionWithCriteria,
} from "@scout-for-lol/data";
import { getGuildCompetitionById } from "#src/database/competition/queries.ts";
import { prisma } from "#src/database/index.ts";

/** Translate a competition domain error into a user-facing request failure. */
export function asCompetitionBadRequest(error: unknown): never {
  const message = error instanceof Error ? error.message : String(error);
  throw new TRPCError({ code: "BAD_REQUEST", message });
}

export async function loadGuildCompetitionOr404(
  competitionId: CompetitionId,
  guildId: DiscordGuildId,
): Promise<CompetitionWithCriteria> {
  const competition = await getGuildCompetitionById(
    prisma,
    competitionId,
    guildId,
  );
  if (competition === undefined) {
    throw new TRPCError({
      code: "NOT_FOUND",
      message: "Competition not found",
    });
  }
  return competition;
}
