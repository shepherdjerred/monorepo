import type { DiscordGuildId } from "@scout-for-lol/data";
import { ChampionPortrait } from "@scout-for-lol/design-system/assets";
import {
  Chip,
  chipVariants,
} from "@scout-for-lol/design-system/components/surfaces/chip";
import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { PageTitle } from "@scout-for-lol/design-system/domain/page/page-title";
import { HeroPanel } from "@scout-for-lol/design-system/domain/profile/hero-panel";
import { PageState } from "@scout-for-lol/design-system/domain/profile/page-states";
import { PersonInitial } from "@scout-for-lol/design-system/domain/profile/person-initial";
import { RowIcon } from "@scout-for-lol/design-system/domain/rows/row-icon";
import { RowList } from "@scout-for-lol/design-system/domain/rows/row-list";
import { SentenceRow } from "@scout-for-lol/design-system/domain/rows/sentence-row";
import { Trophy } from "lucide-react";
import { useId, useState, type ReactNode } from "react";
import { Link } from "react-router";
import {
  HERO_TITLE,
  SECTION_HEADING,
} from "#src/components/friendly-classes.ts";
import { FriendlyPage } from "#src/components/friendly-page.tsx";
import {
  useMyPlayerId,
  useStandings,
} from "#src/hooks/use-competition-standings.ts";
import { useRouteLink } from "#src/hooks/use-route-link.ts";
import { cn } from "#src/lib/cn.ts";
import {
  leaderPhrase,
  scoreLabel,
  type Standing,
  winners,
} from "#src/lib/competitions/standings.ts";
import { dayOf, timeLine } from "#src/lib/competitions/when.ts";
import type { RouterOutputs } from "#src/lib/query/trpc.ts";
import { plural } from "#src/lib/server/manage.ts";

export type ListedCompetition =
  RouterOutputs["competition"]["list"]["items"][number];

/** Finished competitions shown before "See all". */
const FINISHED_PREVIEW = 3;

const time = (value: Date | string | null) =>
  value === null ? Number.POSITIVE_INFINITY : new Date(value).getTime();

function path(guildId: DiscordGuildId, item: ListedCompetition): string {
  return `/g/${guildId}/competitions/${item.id.toString()}`;
}

// The top three are read first to third and drawn second, first, third.
const PODIUM_ORDER = ["order-2", "order-1", "order-3"];

function Podium(props: {
  entries: readonly Standing[];
  item: ListedCompetition;
  myPlayerId: number | undefined;
}) {
  const top = props.entries.slice(0, PODIUM_ORDER.length);
  if (top.length === 0) return null;
  return (
    <ol
      aria-label="Top of the standings"
      className="m-0 flex w-full list-none items-end justify-center gap-3 p-0 md:w-96 md:shrink-0"
    >
      {top.map((entry, index) => (
        <li
          key={entry.playerId}
          className={cn(
            "grid max-w-32 min-w-0 flex-1 basis-0 justify-items-center gap-1 text-center",
            PODIUM_ORDER[index],
          )}
        >
          <PersonInitial
            name={entry.playerName}
            you={entry.playerId === props.myPlayerId}
            size={index === 0 ? "2xl" : "xl"}
          />
          <b className="w-full truncate font-display text-base sm:text-lg">
            <span className="scout-sr-only">{`${entry.rank.toString()}. `}</span>
            {entry.playerName}
          </b>
          <span className="text-sm text-scout-subtle">
            {scoreLabel(entry, props.item.criteria)}
          </span>
        </li>
      ))}
    </ol>
  );
}

/** The running competition that ends soonest: who leads and how long is left. */
function Hero(props: {
  guildId: DiscordGuildId;
  item: ListedCompetition;
  nowMs: number;
  action: ReactNode;
}) {
  const { guildId, item } = props;
  const entries = useStandings(guildId, item);
  const myPlayerId = useMyPlayerId(guildId, item);
  const lead = leaderPhrase(entries, item.criteria, myPlayerId);
  return (
    <HeroPanel aria-labelledby="competition-h" className="[&>div]:w-full">
      <div className="flex flex-col gap-7 md:flex-row md:items-center md:justify-between">
        <div className="min-w-0">
          <h1 id="competition-h" className={HERO_TITLE}>
            {item.title}
          </h1>
          {lead === undefined ? null : (
            <p className="mt-4 mb-0 font-display text-3xl leading-tight text-balance [overflow-wrap:anywhere]">
              {lead}.
            </p>
          )}
          <p className="mt-3 mb-0 text-lg text-scout-subtle">
            {plural(item.participantCount, "player")} ·{" "}
            {timeLine(item, props.nowMs)}
          </p>
          <div className="mt-5 flex flex-wrap gap-2">
            <Link
              to={path(guildId, item)}
              className={chipVariants({ variant: "go" })}
            >
              See standings
            </Link>
            {props.action}
          </div>
        </div>
        <Podium entries={entries} item={item} myPlayerId={myPlayerId} />
      </div>
    </HeroPanel>
  );
}

function Disc({ item: { criteria } }: { item: ListedCompetition }) {
  return criteria.type === "MOST_WINS_CHAMPION" ? (
    <ChampionPortrait
      champion={criteria.championId}
      alt=""
      className="size-11 rounded-full"
    />
  ) : (
    <RowIcon>
      <Trophy size={20} />
    </RowIcon>
  );
}

function Row(props: {
  guildId: DiscordGuildId;
  item: ListedCompetition;
  detail: string;
}) {
  const link = useRouteLink();
  return (
    <SentenceRow
      leading={<Disc item={props.item} />}
      sentence={<b className="[overflow-wrap:anywhere]">{props.item.title}</b>}
      detail={props.detail}
      {...link(path(props.guildId, props.item))}
    />
  );
}

function FinishedRow(props: {
  guildId: DiscordGuildId;
  item: ListedCompetition;
  nowMs: number;
}) {
  const { item } = props;
  const link = useRouteLink();
  const cancelled = item.status === "CANCELLED";
  const entries = useStandings(props.guildId, item);
  const facts = [timeLine(item, props.nowMs)];
  const result = cancelled ? undefined : winners(entries);
  if (result) facts.unshift(scoreLabel(result.first, item.criteria));
  return (
    <SentenceRow
      leading={
        result?.tied === false ? (
          <PersonInitial name={result.who} />
        ) : (
          <Disc item={item} />
        )
      }
      sentence={
        <b className="[overflow-wrap:anywhere]">
          {result === undefined
            ? item.title
            : `${result.who} ${result.tied ? "tied in" : "won"} ${item.title}`}
        </b>
      }
      detail={facts.join(" · ")}
      {...link(path(props.guildId, item))}
    />
  );
}

function Section(props: { title: string; children: ReactNode }) {
  const id = useId();
  return (
    <Panel asChild>
      <section aria-labelledby={id} className="grid min-w-0 gap-4">
        <h2 id={id} className={SECTION_HEADING}>
          {props.title}
        </h2>
        {props.children}
      </section>
    </Panel>
  );
}

export type MoreControl = { busy: boolean; load: () => void } | undefined;

function More(props: { more: MoreControl; label: string }) {
  if (props.more === undefined) return null;
  return (
    <Chip
      variant="ghost"
      className="justify-self-start"
      disabled={props.more.busy}
      onClick={props.more.load}
    >
      {props.more.busy ? "Loading…" : props.label}
    </Chip>
  );
}

/** Ended and cancelled competitions, newest first, a few until asked. */
function Finished(props: {
  guildId: DiscordGuildId;
  items: readonly ListedCompetition[];
  nowMs: number;
  more: MoreControl;
}) {
  const [all, setAll] = useState(false);
  const shown = all ? props.items : props.items.slice(0, FINISHED_PREVIEW);
  if (props.items.length === 0 && props.more === undefined) return null;
  return (
    <Section title="Finished">
      <RowList aria-label="Finished competitions">
        {shown.map((item) => (
          <FinishedRow
            key={item.id}
            guildId={props.guildId}
            item={item}
            nowMs={props.nowMs}
          />
        ))}
      </RowList>
      {!all && props.items.length > FINISHED_PREVIEW ? (
        <Chip
          variant="ghost"
          className="justify-self-start"
          onClick={() => {
            setAll(true);
          }}
        >
          See all
        </Chip>
      ) : (
        <More more={props.more} label="Load more" />
      )}
    </Section>
  );
}

export function CompetitionListView(props: {
  guildId: DiscordGuildId;
  /** Running and coming up. */
  current: readonly ListedCompetition[];
  /** Ended and cancelled, as far as they have been loaded. */
  finished: readonly ListedCompetition[];
  moreCurrent: MoreControl;
  moreFinished: MoreControl;
  finishedError: { retry: () => void } | undefined;
  canCreate: boolean;
}) {
  const { guildId, finished } = props;
  const [nowMs] = useState(() => Date.now());
  const running = props.current
    .filter((item) => item.status === "ACTIVE")
    .toSorted((a, b) => time(a.endDate) - time(b.endDate));
  const upcoming = props.current
    .filter((item) => item.status === "DRAFT")
    .toSorted((a, b) => time(a.startDate) - time(b.startDate));
  const ended = finished.toSorted((a, b) => time(b.endDate) - time(a.endDate));
  const [featured, ...others] = running;
  const newButton = (variant: "go" | "default") =>
    props.canCreate ? (
      <Link
        to={`/g/${guildId}/competitions/new`}
        className={chipVariants({ variant })}
      >
        New competition
      </Link>
    ) : undefined;
  const empty =
    props.current.length === 0 &&
    ended.length === 0 &&
    props.moreCurrent === undefined &&
    props.moreFinished === undefined &&
    props.finishedError === undefined;

  if (empty) {
    return (
      <FriendlyPage>
        <PageState
          kind="empty"
          level={1}
          id="competitions-h"
          title="Competitions"
          lead="No competitions yet."
          actions={newButton("go")}
        />
      </FriendlyPage>
    );
  }

  return (
    <FriendlyPage>
      {featured === undefined ? (
        <PageTitle title="Competitions" actions={newButton("go")} />
      ) : (
        <Hero
          guildId={guildId}
          item={featured}
          nowMs={nowMs}
          action={newButton("default")}
        />
      )}
      {others.length === 0 ? null : (
        <Section title="Also running">
          <RowList aria-label="Also running">
            {others.map((item) => (
              <Row
                key={item.id}
                guildId={guildId}
                item={item}
                detail={`${timeLine(item, nowMs)} · ${plural(item.participantCount, "player")}`}
              />
            ))}
          </RowList>
        </Section>
      )}
      {upcoming.length === 0 ? null : (
        <Section title="Coming up">
          <RowList aria-label="Coming up">
            {upcoming.map((item) => (
              <Row
                key={item.id}
                guildId={guildId}
                item={item}
                detail={`${item.startDate === null ? "Not started" : `Starts ${dayOf(item.startDate, item.analysisTimezone, nowMs)}`} · ${plural(item.participantCount, "player")} in`}
              />
            ))}
          </RowList>
        </Section>
      )}
      <More more={props.moreCurrent} label="Load more competitions" />
      {props.finishedError === undefined ? (
        <Finished
          guildId={guildId}
          items={ended}
          nowMs={nowMs}
          more={props.moreFinished}
        />
      ) : (
        <div role="alert" className="flex flex-wrap items-center gap-3">
          <p className="m-0 text-scout-danger">
            Couldn’t load finished competitions.
          </p>
          <Chip variant="ghost" onClick={props.finishedError.retry}>
            Retry
          </Chip>
        </div>
      )}
    </FriendlyPage>
  );
}
