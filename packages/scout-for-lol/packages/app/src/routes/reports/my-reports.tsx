import { Panel } from "@scout-for-lol/design-system/components/surfaces/panel";
import { Loaded } from "@shepherdjerred/loaded";
import { useInfiniteQuery } from "@tanstack/react-query";
import { BarChart3 } from "lucide-react";
import { useState } from "react";
import { NOTE, SECTION_HEADING } from "#src/components/friendly-classes.ts";
import {
  FriendlyPage,
  FriendlyPageLoading,
  FriendlyPageUnavailable,
} from "#src/components/friendly-page.tsx";
import {
  MineEmpty,
  MineRow,
  MineRows,
  MoreButton,
  PartialNotice,
} from "#src/components/mine/mine-parts.tsx";
import { NewButton } from "#src/components/mine/new-button.tsx";
import {
  REPORT_MINE_INPUT,
  MINE_QUERY_OPTIONS,
} from "#src/lib/mine-queries.ts";
import { useTRPC } from "#src/lib/query/trpc.ts";
import {
  groupByServer,
  nextRunLine,
  reportLine,
  reportPath,
  type ReportGroup,
} from "#src/lib/reports/mine.ts";

function ServerReports(props: { group: ReportGroup }) {
  const id = `reports-${props.group.serverId}`;
  return (
    <Panel asChild>
      <section aria-labelledby={id} className="grid gap-5">
        <h2 id={id} className={SECTION_HEADING}>
          {props.group.serverName}
        </h2>
        <MineRows>
          {props.group.reports.map((report) => (
            <MineRow
              key={report.id}
              disc={<BarChart3 size={20} />}
              title={report.title}
              detail={reportLine(report)}
              to={reportPath(report)}
              note={
                report.isEnabled ? undefined : <span className={NOTE}>Off</span>
              }
            />
          ))}
        </MineRows>
      </section>
    </Panel>
  );
}

export function MyReports() {
  const trpc = useTRPC();
  const query = useInfiniteQuery(
    trpc.report.mine.infiniteQueryOptions(
      REPORT_MINE_INPUT,
      MINE_QUERY_OPTIONS,
    ),
  );
  // `strict`: the list must not outlive the access behind it.
  const loaded = Loaded.strict(Loaded.fromQuery(query, ["reports"]));
  const retry = () => void query.refetch();
  const [now] = useState(() => new Date());

  if (loaded.status === "loading") return <FriendlyPageLoading />;
  if (loaded.status === "error") {
    return (
      <FriendlyPageUnavailable
        id="reports-h"
        title="Reports"
        lead="Couldn’t load your reports."
        onRetry={retry}
      />
    );
  }

  const { pages } = loaded.data;
  const reports = pages.flatMap((page) => page.items);
  const total = pages[0]?.total ?? 0;
  const partial = pages.some((page) => page.partial);
  const next = nextRunLine(pages[0]?.nextRunAt ?? null, now);
  const newButton = <NewButton resource="reports" label="New report" />;

  if (reports.length === 0) {
    return (
      <FriendlyPage>
        {partial ? <PartialNotice onRetry={retry} /> : null}
        <MineEmpty
          title="Reports"
          lead={partial ? "None to show." : "No reports yet."}
          action={newButton}
        />
      </FriendlyPage>
    );
  }

  return (
    <FriendlyPage>
      {partial ? <PartialNotice onRetry={retry} /> : null}
      <header className="flex flex-col items-start gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="m-0 font-display text-5xl leading-none font-bold">
            {`${total.toString()} ${total === 1 ? "report" : "reports"}`}
          </h1>
          {next === undefined ? null : (
            <p className="mt-3 mb-0 font-display text-3xl leading-tight">
              {next}
            </p>
          )}
        </div>
        {newButton}
      </header>
      {groupByServer(reports).map((group) => (
        <ServerReports key={group.serverId} group={group} />
      ))}
      {query.hasNextPage ? (
        <MoreButton
          label="Load more"
          busy={query.isFetchingNextPage}
          onClick={() => void query.fetchNextPage()}
        />
      ) : null}
    </FriendlyPage>
  );
}
