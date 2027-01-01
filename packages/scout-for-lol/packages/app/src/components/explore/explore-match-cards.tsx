import type { ReactNode } from "react";
import type {
  ExploreMatchCard,
  ExploreMatchSnapshot,
} from "@scout-for-lol/data";
import { Chip } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { ChampionIcon } from "#src/components/match/champion-icon.tsx";
import { MatchObjectivesSummary } from "#src/components/match/match-objectives-summary.tsx";
import { queueName } from "#src/components/match-story/match-model.ts";
import { useSpaLink } from "#src/hooks/use-spa-link.ts";
import { formatRiotId } from "#src/lib/format/riot-id-format.ts";
import {
  matchFacts,
  matchLength,
  matchMapLabel,
  teamName,
} from "#src/lib/player/match-review.ts";

type Team = ExploreMatchSnapshot["teams"][number];

function matchLabel(match: ExploreMatchSnapshot): string {
  return match.queue === null
    ? `Queue ${match.queueId.toString()}`
    : queueName(match.queue);
}

function TeamChampions(props: { team: Team }) {
  return (
    <div
      className="flex flex-wrap gap-1.5"
      // A plain div has no role that can carry a name; `group` is what lets the
      // label below be announced.
      role="group"
      aria-label={`${teamName(props.team.teamId)} champions`}
    >
      {props.team.participants.map((participant, index) => (
        <ChampionIcon
          key={participant.participantId ?? `slot:${index.toString()}`}
          championName={participant.championName}
          className="size-8 rounded-full"
        />
      ))}
    </div>
  );
}

function TeamPlayers(props: { team: Team }) {
  return (
    <ul className="space-y-2.5">
      {props.team.participants.map((participant, index) => (
        <li
          key={participant.participantId ?? `slot:${index.toString()}`}
          className="flex items-center gap-2.5"
        >
          <ChampionIcon
            championName={participant.championName}
            className="rounded-full"
            decorative
          />
          <span className="min-w-0 flex-1 truncate font-semibold">
            {formatRiotId(participant.riotId, "Unknown Riot ID")}
          </span>
          <span className="tabular-nums text-scout-subtle">
            {participant.kills.toString()} / {participant.deaths.toString()} /{" "}
            {participant.assists.toString()}
          </span>
        </li>
      ))}
    </ul>
  );
}

/** The queue, when it was and the score, above whatever the size shows. */
function MatchPanel(props: {
  match: ExploreMatchSnapshot;
  /** The patch and the map too. */
  full: boolean;
  children: ReactNode;
}) {
  const { match } = props;
  const facts = matchFacts(match);
  const shown = [
    facts.when,
    matchLength(match.gameDurationSeconds),
    ...(props.full ? [facts.patch, matchMapLabel(match.mapId)] : []),
  ].filter((fact) => fact !== "");
  return (
    <Panel className="neutral-lines space-y-4 !px-5 !py-5 sm:!px-6">
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <h3 className="min-w-0 font-display text-xl leading-tight font-bold">
          {matchLabel(match)}
        </h3>
        <p className="font-display text-xl font-bold tabular-nums">
          {match.teams.map((team) => team.kills.toLocaleString()).join(" – ")}
        </p>
        <p className="w-full text-[0.9375rem] text-scout-subtle">
          {shown.join(" · ")}
        </p>
      </div>
      {props.children}
    </Panel>
  );
}

function TeamHeading(props: { team: Team }) {
  const { team } = props;
  return (
    <h4 className="flex flex-wrap items-baseline justify-between gap-x-3">
      <span className="font-semibold">
        {teamName(team.teamId)} · {team.win ? "Victory" : "Defeat"}
      </span>
      <span className="text-[0.9375rem] tabular-nums text-scout-subtle">
        {team.kills.toLocaleString()} kills
      </span>
    </h4>
  );
}

function MatchTeams(props: {
  match: ExploreMatchSnapshot;
  children: (team: Team) => ReactNode;
}) {
  return (
    <div className="grid gap-x-8 gap-y-5 border-t border-scout-border pt-4 sm:grid-cols-2">
      {props.match.teams.map((team) => (
        <div key={team.teamId} className="min-w-0 space-y-3">
          <TeamHeading team={team} />
          {props.children(team)}
        </div>
      ))}
    </div>
  );
}

function MatchLink(props: { match: ExploreMatchSnapshot }) {
  const link = useSpaLink(
    `/explore/matches/${encodeURIComponent(props.match.matchId)}`,
  );
  return <Chip {...link}>View match details</Chip>;
}

function ExploreMatchCardView(props: { card: ExploreMatchCard }) {
  const { match, size } = props.card;
  switch (size) {
    case "S": {
      return (
        <MatchPanel match={match} full={false}>
          <div className="flex flex-wrap gap-x-6 gap-y-2">
            {match.teams.map((team) => (
              <TeamChampions key={team.teamId} team={team} />
            ))}
          </div>
        </MatchPanel>
      );
    }
    case "M": {
      return (
        <MatchPanel match={match} full>
          <MatchTeams match={match}>
            {(team) => <TeamChampions team={team} />}
          </MatchTeams>
          <MatchLink match={match} />
        </MatchPanel>
      );
    }
    case "L": {
      return (
        <MatchPanel match={match} full>
          <MatchTeams match={match}>
            {(team) => (
              <>
                <TeamPlayers team={team} />
                <p className="text-[0.9375rem] text-scout-subtle">
                  <MatchObjectivesSummary objectives={team.objectives} />
                </p>
              </>
            )}
          </MatchTeams>
          <MatchLink match={match} />
        </MatchPanel>
      );
    }
  }
}

export function ExploreMatchCards(props: { cards: ExploreMatchCard[] }) {
  if (props.cards.length === 0) return null;
  return (
    <div className="space-y-3" role="group" aria-label="Match cards">
      {props.cards.map((card) => (
        <ExploreMatchCardView key={card.match.matchId} card={card} />
      ))}
    </div>
  );
}
