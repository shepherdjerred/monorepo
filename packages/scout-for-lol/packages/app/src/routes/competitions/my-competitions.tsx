import { Loaded } from "@shepherdjerred/loaded";
import { useInfiniteQuery } from "@tanstack/react-query";
import { useState, type ReactNode } from "react";
import {
  CompetitionHero,
  CompetitionSection,
  FinishedSection,
} from "#src/components/mine/competition-sections.tsx";
import {
  MineEmpty,
  MoreButton,
  PartialNotice,
} from "#src/components/mine/mine-parts.tsx";
import { NewButton } from "#src/components/mine/new-button.tsx";
import {
  FriendlyPage,
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import {
  byLatestEnd,
  byStart,
  byUrgency,
  endsLine,
  FINISHED_PREVIEW,
  playersLabel,
  startsLine,
  type MineCompetition,
} from "#src/lib/competitions/mine.ts";
import {
  competitionMineInput,
  type COMPETITION_STATES,
  MINE_QUERY_OPTIONS,
} from "#src/lib/mine-queries.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";

/** One state's competitions across the viewer's servers, a page at a time. */
function useMine(state: (typeof COMPETITION_STATES)[number]) {
  const trpc = useTRPC();
  const query = useInfiniteQuery(
    trpc.competition.mine.infiniteQueryOptions(
      competitionMineInput(state),
      MINE_QUERY_OPTIONS,
    ),
  );
  // Access is re-checked on every read: `strict` drops the retained list when
  // a refresh fails, so nothing outlives the permission behind it.
  const loaded = Loaded.strict(
    Loaded.map(Loaded.fromQuery(query, [state]), ({ pages }) => ({
      items: pages.flatMap((page) => page.items),
      total: pages[0]?.total ?? 0,
      partial: pages.some((page) => page.partial),
    })),
  );
  return { query, loaded };
}

function More(props: { mine: ReturnType<typeof useMine> }) {
  const { query } = props.mine;
  if (!query.hasNextPage) return null;
  return (
    <MoreButton
      label="Load more"
      busy={query.isFetchingNextPage}
      onClick={() => void query.fetchNextPage()}
    />
  );
}

/** Everything under the lead: what else is running, coming up and finished. */
function Rest(props: {
  running: readonly MineCompetition[];
  sections: {
    upcoming: { items: MineCompetition[] };
    finished: { items: MineCompetition[]; total: number };
  };
  showServer: boolean;
  now: Date;
  more: { active: ReactNode; upcoming: ReactNode; finished: ReactNode };
}) {
  const [allFinished, setAllFinished] = useState(false);
  const { running, sections, showServer, now } = props;
  const comingUp = byStart(sections.upcoming.items);
  const done = byLatestEnd(sections.finished.items);
  return (
    <>
      {running.length === 0 ? null : (
        <CompetitionSection
          id="running-h"
          title="Also running"
          items={running}
          showServer={showServer}
          detail={(item) =>
            `${endsLine(item, now)} · ${playersLabel(item.participantCount)}`
          }
        >
          {props.more.active}
        </CompetitionSection>
      )}
      {comingUp.length === 0 ? null : (
        <CompetitionSection
          id="upcoming-h"
          title="Coming up"
          items={comingUp}
          showServer={showServer}
          detail={(item) =>
            `${startsLine(item, now)} · ${playersLabel(item.participantCount)} in`
          }
        >
          {props.more.upcoming}
        </CompetitionSection>
      )}
      {done.length === 0 ? null : (
        <FinishedSection
          items={allFinished ? done : done.slice(0, FINISHED_PREVIEW)}
          showServer={showServer}
          now={now}
        >
          {allFinished ? (
            props.more.finished
          ) : sections.finished.total > FINISHED_PREVIEW ? (
            <MoreButton
              label={`See all ${sections.finished.total.toString()}`}
              busy={false}
              onClick={() => {
                setAllFinished(true);
              }}
            />
          ) : null}
        </FinishedSection>
      )}
    </>
  );
}

export function MyCompetitions() {
  const active = useMine("active");
  const upcoming = useMine("upcoming");
  const finished = useMine("finished");
  const [now] = useState(() => new Date());
  const retry = () => {
    void active.query.refetch();
    void upcoming.query.refetch();
    void finished.query.refetch();
  };

  const loaded = Loaded.all({
    active: active.loaded,
    upcoming: upcoming.loaded,
    finished: finished.loaded,
  });
  if (loaded.status === "loading") return <FriendlyPageLoading />;
  if (loaded.status === "error") {
    return (
      <FriendlyPageUnavailable
        id="competitions-h"
        title="Competitions"
        lead="Couldn’t load your competitions."
        onRetry={retry}
      />
    );
  }

  const data = loaded.data;
  const partial =
    data.active.partial || data.upcoming.partial || data.finished.partial;
  const items = [
    ...data.active.items,
    ...data.upcoming.items,
    ...data.finished.items,
  ];
  const showServer = new Set(items.map((item) => item.serverId)).size > 1;
  const [featured, ...running] = byUrgency(data.active.items);
  const newButton = (
    <NewButton resource="competitions" label="New competition" />
  );

  if (items.length === 0) {
    return (
      <FriendlyPage>
        {partial ? <PartialNotice onRetry={retry} /> : null}
        <MineEmpty
          title="Competitions"
          lead={partial ? "None to show." : "No competitions yet."}
          action={newButton}
        />
      </FriendlyPage>
    );
  }

  return (
    <FriendlyPage>
      {partial ? <PartialNotice onRetry={retry} /> : null}
      {featured === undefined ? (
        <div className="flex flex-wrap items-center justify-between gap-4">
          <h1 className="m-0 font-display text-4xl font-bold">Competitions</h1>
          {newButton}
        </div>
      ) : (
        <CompetitionHero
          item={featured}
          showServer={showServer}
          now={now}
          action={
            <NewButton
              resource="competitions"
              label="New competition"
              secondary
            />
          }
        />
      )}
      <Rest
        running={running}
        sections={data}
        showServer={showServer}
        now={now}
        more={{
          active: <More mine={active} />,
          upcoming: <More mine={upcoming} />,
          finished: <More mine={finished} />,
        }}
      />
    </FriendlyPage>
  );
}
