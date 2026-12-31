import { ChampionPortrait } from "@scout-for-lol/design-system/assets";
import { chipVariants } from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { useQuery } from "@tanstack/react-query";
import { Trophy } from "lucide-react";
import type { ReactNode } from "react";
import { Link } from "react-router";
import {
  HERO_TITLE,
  NOTE,
  SECTION_HEADING,
} from "#src/components/friendly-classes.ts";
import { MineRow, MineRows } from "#src/components/mine/mine-parts.tsx";
import {
  competitionPath,
  endedMonth,
  endsLine,
  leaderLine,
  playersLabel,
  scoreLabel,
  type MineCompetition,
  type Standing,
} from "#src/lib/competitions/mine.ts";
import { cn } from "#src/lib/cn.ts";
import { PROTECTED_QUERY_OPTIONS } from "#src/lib/query/protected-query-options.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** A competition's cached standings, by the same read its own page makes. */
function useStandings(item: MineCompetition): readonly Standing[] {
  const trpc = useTRPC();
  const board = useQuery(
    trpc.competition.leaderboard.queryOptions(
      { guildId: item.serverId, competitionId: item.id },
      PROTECTED_QUERY_OPTIONS,
    ),
  );
  return board.isError ? [] : (board.data?.entries ?? []);
}

function CompetitionDisc(props: { item: MineCompetition }) {
  const { criteria } = props.item;
  return criteria.type === "MOST_WINS_CHAMPION" ? (
    <ChampionPortrait
      champion={criteria.championId}
      alt=""
      className="size-11 rounded-full"
    />
  ) : (
    <Trophy size={20} />
  );
}

const PODIUM_ORDER = ["order-2 pb-4", "order-1", "order-3"];

/**
 * The top three. Read first to third; drawn second, first, third, with the
 * leader raised in the middle.
 */
function Podium(props: {
  entries: readonly Standing[];
  item: MineCompetition;
}) {
  const top = props.entries.slice(0, PODIUM_ORDER.length);
  if (top.length === 0) return null;
  return (
    <ol
      aria-label="Top of the standings"
      className="m-0 flex list-none items-end justify-center gap-4 p-0"
    >
      {top.map((entry, index) => (
        <li
          key={entry.playerId}
          className={cn(
            "grid max-w-32 justify-items-center gap-1 text-center",
            PODIUM_ORDER[index],
          )}
        >
          <PersonInitial
            name={entry.playerName}
            you={entry.playerId === props.item.me?.playerId}
            size="l"
          />
          <b className="font-display text-lg [overflow-wrap:anywhere]">
            <span className="scout-sr-only">{`${entry.rank.toString()}. `}</span>
            {entry.playerName}
          </b>
          <span className="text-sm text-scout-subtle">
            {scoreLabel(entry.score, props.item.criteria)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The running competition that matters most: who leads and when it ends. */
export function CompetitionHero(props: {
  item: MineCompetition;
  showServer: boolean;
  now: Date;
  action: ReactNode;
}) {
  const { item } = props;
  const entries = useStandings(item);
  const lead = leaderLine(entries, item.criteria, item.me?.playerId);
  const facts = [
    ...(props.showServer ? [item.serverName] : []),
    playersLabel(item.participantCount),
    endsLine(item, props.now),
  ];
  return (
    <HeroPanel aria-labelledby="competition-h" className="[&>div]:w-full">
      <div className="flex flex-col gap-7 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 id="competition-h" className={HERO_TITLE}>
            {item.title}
          </h1>
          {lead === undefined ? null : (
            <p className="mt-4 mb-0 font-display text-3xl leading-tight text-balance">
              {lead}
            </p>
          )}
          <p className="mt-3 mb-0 text-lg text-scout-subtle">
            {facts.join(" · ")}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link
              to={competitionPath(item)}
              className={chipVariants({ variant: "go" })}
            >
              See standings
            </Link>
            {props.action}
          </div>
        </div>
        <Podium entries={entries} item={item} />
      </div>
    </HeroPanel>
  );
}

export function CompetitionSection(props: {
  id: string;
  title: string;
  items: readonly MineCompetition[];
  showServer: boolean;
  detail: (item: MineCompetition) => string;
  children?: ReactNode;
}) {
  return (
    <Panel asChild>
      <section aria-labelledby={props.id} className="grid gap-5">
        <h2 id={props.id} className={SECTION_HEADING}>
          {props.title}
        </h2>
        <MineRows>
          {props.items.map((item) => (
            <MineRow
              key={item.id}
              disc={<CompetitionDisc item={item} />}
              title={item.title}
              detail={[
                ...(props.showServer ? [item.serverName] : []),
                props.detail(item),
              ].join(" · ")}
              to={competitionPath(item)}
              note={
                item.me === null ? undefined : (
                  <span className={NOTE}>
                    {item.me.invited ? "Invited" : "You’re in"}
                  </span>
                )
              }
            />
          ))}
        </MineRows>
        {props.children}
      </section>
    </Panel>
  );
}

function FinishedRow(props: {
  item: MineCompetition;
  showServer: boolean;
  now: Date;
}) {
  const { item } = props;
  const [winner] = useStandings(item);
  const month = endedMonth(item, props.now);
  const facts =
    winner === undefined
      ? [`Ended in ${month}`]
      : [`${scoreLabel(winner.score, item.criteria)}, in ${month}`];
  return (
    <MineRow
      disc={
        winner === undefined ? (
          <CompetitionDisc item={item} />
        ) : (
          <PersonInitial name={winner.playerName} />
        )
      }
      title={
        winner === undefined
          ? item.title
          : `${winner.playerName} won ${item.title}`
      }
      detail={[...(props.showServer ? [item.serverName] : []), ...facts].join(
        " · ",
      )}
      to={competitionPath(item)}
    />
  );
}

export function FinishedSection(props: {
  items: readonly MineCompetition[];
  showServer: boolean;
  now: Date;
  children?: ReactNode;
}) {
  return (
    <Panel asChild>
      <section aria-labelledby="finished-h" className="grid gap-5">
        <h2 id="finished-h" className={SECTION_HEADING}>
          Finished
        </h2>
        <MineRows>
          {props.items.map((item) => (
            <FinishedRow
              key={item.id}
              item={item}
              showServer={props.showServer}
              now={props.now}
            />
          ))}
        </MineRows>
        {props.children}
      </section>
    </Panel>
  );
}
