import type { DiscordGuildId } from "@scout-for-lol/data";
import { TimeRing } from "@scout-for-lol/design-system/art";
import { useQuery } from "@tanstack/react-query";
import { useState } from "react";
import { ServerCompetitionPanel } from "#src/components/server/server-competition-panel.tsx";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/**
 * The competition running on a server now. It is an extra on the page: with
 * none running, or none readable, the page simply doesn't have the panel.
 */
export function ServerCompetition(props: { guildId: DiscordGuildId }) {
  const trpc = useTRPC();
  const [nowMs] = useState(() => Date.now());
  const query = useQuery(
    trpc.competition.list.queryOptions(
      { guildId: props.guildId, activeOnly: true, limit: 3 },
      { staleTime: STALE_TIME_SLOW_LIST, retry: false },
    ),
  );
  for (const competition of query.data?.items ?? []) {
    if (competition.startDate === null || competition.endDate === null) {
      continue;
    }
    const start = new Date(competition.startDate).getTime();
    const end = new Date(competition.endDate).getTime();
    if (start > nowMs || end <= nowMs) continue;
    return (
      <ServerCompetitionPanel
        title={competition.title}
        to={`/g/${props.guildId}/competitions/${competition.id.toString()}`}
        daysLeft={Math.ceil((end - nowMs) / 86_400_000)}
        art={
          <TimeRing
            elapsed={(nowMs - start) / 86_400_000}
            total={Math.ceil((end - start) / 86_400_000)}
          />
        }
      />
    );
  }
  return null;
}
