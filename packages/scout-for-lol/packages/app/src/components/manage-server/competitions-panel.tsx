import type { DiscordGuildId } from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { useQuery } from "@tanstack/react-query";
import { Trophy } from "lucide-react";
import { useState } from "react";
import { Link, useHref, useNavigate } from "react-router";
import {
  ManageSection,
  NothingYet,
  SectionPending,
} from "#src/components/manage-server/manage-section.tsx";
import { STALE_TIME_SLOW_LIST } from "#src/lib/query/stale-times.ts";
import { useTRPC, type RouterOutputs } from "#src/lib/query/trpc.ts";
import { competitionWhen, plural } from "#src/lib/server/manage.ts";

type Competition = RouterOutputs["competition"]["list"]["items"][number];

export function CompetitionRow(props: {
  guildId: DiscordGuildId;
  competition: Competition;
}) {
  const { competition } = props;
  const to = `/g/${props.guildId}/competitions/${competition.id.toString()}`;
  const href = useHref(to);
  const navigate = useNavigate();
  const [nowMs] = useState(() => Date.now());
  return (
    <SentenceRow
      leading={
        <RowIcon>
          <Trophy size={20} />
        </RowIcon>
      }
      sentence={<b className="[overflow-wrap:anywhere]">{competition.title}</b>}
      detail={`${competitionWhen(competition, nowMs)}. ${plural(competition.participantCount, "player")} in.`}
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        void navigate(to);
      }}
    />
  );
}

export function CompetitionsPanel(props: { guildId: DiscordGuildId }) {
  const trpc = useTRPC();
  const query = useQuery(
    trpc.competition.list.queryOptions(
      { guildId: props.guildId, activeOnly: true, limit: 3 },
      { staleTime: STALE_TIME_SLOW_LIST },
    ),
  );
  // With nothing running, finished ones are still only reachable from here.
  const finished = useQuery(
    trpc.competition.list.queryOptions(
      { guildId: props.guildId, activeOnly: false, limit: 1 },
      {
        enabled: query.data?.items.length === 0,
        staleTime: STALE_TIME_SLOW_LIST,
      },
    ),
  );
  if (query.data === undefined) {
    return query.isError ? (
      <SectionPending
        state="error"
        title="Competitions didn’t load"
        onRetry={() => void query.refetch()}
      />
    ) : (
      <SectionPending state="loading" />
    );
  }
  return (
    <ManageSection
      title="Competitions"
      action={
        query.data.items.length > 0 ||
        (finished.data?.items.length ?? 0) > 0 ? (
          <Link
            to={`/g/${props.guildId}/competitions`}
            className={chipVariants({ variant: "ghost" })}
          >
            See all
          </Link>
        ) : undefined
      }
    >
      {query.data.items.length === 0 ? (
        <NothingYet>Nothing running.</NothingYet>
      ) : (
        <RowList aria-label="Competitions">
          {query.data.items.map((competition) => (
            <CompetitionRow
              key={competition.id}
              guildId={props.guildId}
              competition={competition}
            />
          ))}
        </RowList>
      )}
    </ManageSection>
  );
}
