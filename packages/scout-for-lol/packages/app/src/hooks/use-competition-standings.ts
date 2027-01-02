import type { DiscordGuildId } from "@scout-for-lol/data";
import { useQuery } from "@tanstack/react-query";
import type { Standing } from "#src/lib/competitions/standings.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";

type ListedCompetition = RouterOutputs["competition"]["list"]["items"][number];

/** A competition's cached standings, by the same read its own page makes. */
export function useStandings(
  guildId: DiscordGuildId,
  item: ListedCompetition,
): readonly Standing[] {
  const trpc = useTRPC();
  const board = useQuery(
    trpc.competition.leaderboard.queryOptions({
      guildId,
      competitionId: item.id,
    }),
  );
  return board.data?.entries ?? [];
}

/** The viewer's place among a competition's players, when they are in it. */
export function useMyPlayerId(
  guildId: DiscordGuildId,
  item: ListedCompetition,
): number | undefined {
  const trpc = useTRPC();
  const me = useQuery(trpc.auth.me.queryOptions());
  const detail = useQuery(
    trpc.competition.get.queryOptions({ guildId, competitionId: item.id }),
  );
  return detail.data?.participants.find(
    (participant) =>
      me.data !== undefined && participant.discordId === me.data.discordId,
  )?.playerId;
}
