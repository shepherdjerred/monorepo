import {
  ParticipantStatusSchema,
  participantStatusToString,
  type DiscordGuildId,
} from "@scout-for-lol/data";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { Trophy } from "lucide-react";
import { useState } from "react";
import { useHref, useNavigate } from "react-router";
import {
  ManageSection,
  NothingYet,
} from "#src/components/manage-server/manage-section.tsx";
import type { PlayerCompetition } from "#src/components/player/manage/player-types.ts";
import { competitionWhen } from "#src/lib/server/manage.ts";

function statusOf(row: PlayerCompetition): string {
  return row.competition.isCancelled ? "CANCELLED" : row.competition.status;
}

function isOver(row: PlayerCompetition): boolean {
  const status = statusOf(row);
  return status === "ENDED" || status === "CANCELLED";
}

function CompetingRow(props: {
  guildId: DiscordGuildId;
  row: PlayerCompetition;
  nowMs: number;
}) {
  const { competition } = props.row;
  const to = `/g/${props.guildId}/competitions/${competition.id.toString()}`;
  const href = useHref(to);
  const navigate = useNavigate();
  const joined = ParticipantStatusSchema.parse(props.row.status);
  const when = competitionWhen(
    { ...competition, status: statusOf(props.row) },
    props.nowMs,
  );
  return (
    <SentenceRow
      className="max-sm:gap-3 max-sm:px-0"
      leading={
        <RowIcon>
          <Trophy size={20} />
        </RowIcon>
      }
      sentence={<b className="[overflow-wrap:anywhere]">{competition.title}</b>}
      detail={
        joined === "JOINED"
          ? `${when}.`
          : `${when}. ${participantStatusToString(joined)}.`
      }
      href={href}
      onClick={(event) => {
        if (event.metaKey || event.ctrlKey || event.shiftKey) return;
        event.preventDefault();
        void navigate(to);
      }}
    />
  );
}

export function CompetingPanel(props: {
  guildId: DiscordGuildId;
  competitions: readonly PlayerCompetition[];
}) {
  const [showOver, setShowOver] = useState(false);
  const [nowMs] = useState(() => Date.now());
  const rows = props.competitions.filter((row) => showOver || !isOver(row));
  return (
    <ManageSection
      title="Competing in"
      action={
        props.competitions.some(isOver) ? (
          <button
            type="button"
            className={chipVariants({ variant: "ghost" })}
            onClick={() => {
              setShowOver((previous) => !previous);
            }}
          >
            {showOver ? "Hide ended" : "Show ended"}
          </button>
        ) : undefined
      }
    >
      {rows.length === 0 ? (
        <NothingYet>Nothing running.</NothingYet>
      ) : (
        <RowList aria-label="Competing in">
          {rows.map((row) => (
            <CompetingRow
              key={row.id}
              guildId={props.guildId}
              row={row}
              nowMs={nowMs}
            />
          ))}
        </RowList>
      )}
    </ManageSection>
  );
}
