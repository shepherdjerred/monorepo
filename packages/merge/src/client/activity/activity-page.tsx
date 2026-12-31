import {
  Banner,
  Button,
  HeaderBar,
  State,
  useNow,
} from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  MergeActivitySchema,
  type MergeActivity,
} from "@shepherdjerred/ops-model/merge-activity.ts";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Eye, RefreshCw, GitBranch } from "lucide-react";
import { useId } from "react";
import { QueueToolbar, ThroughputChip } from "#src/client/queue-header.tsx";
import { readTitles, useBatchOwners } from "#src/client/queue-page.tsx";
import {
  computeThroughputSummary,
  group,
  matches,
  primaryPull,
  queueKey,
  denied,
  type Group,
  type ParseGithub,
  type ReadBatchOwners,
} from "#src/client/queue-model.ts";
import { QueueMap } from "./map.tsx";
import { activityRows } from "./map-layout.ts";
import { QueueTimeline } from "./timeline.tsx";
import { History, Summary } from "./activity-detail.tsx";
import { Glossary } from "./glossary.tsx";
import type { VisualProps } from "./visual-model.ts";
import "./activity.css";

type Selection = {
  view?: "map" | "timeline" | undefined;
  batch?: string | undefined;
  pr?: number | undefined;
  run?: string | undefined;
  filter?: Group | undefined;
  q?: string | undefined;
};
type Props = {
  selection: Selection;
  change: (patch: Selection) => void;
  readOwners: ReadBatchOwners;
  parseGithub: ParseGithub;
};

async function readActivity(
  signal: AbortSignal,
  batch: string | undefined,
): Promise<QueryOutcome<MergeActivity>> {
  const response = await fetch(
    "/api/merge/v1/activity" +
      (batch === undefined ? "" : "?batch=" + encodeURIComponent(batch)),
    { cache: "no-store", redirect: "error", signal },
  );
  if (response.status === 401 || response.status === 403) return denied;
  if (response.status === 404)
    return {
      kind: "unavailable",
      error: "Merge activity is unavailable on this Hub.",
    };
  if (!response.ok) throw new Error("Could not load Merge activity.");
  return {
    kind: "data",
    value: MergeActivitySchema.parse(await response.json()),
  };
}

type ContentProps = Props & {
  data: MergeActivity;
  scope: string;
  stale: boolean;
  now: number;
};
function chooseCurrent(rows: VisualProps["rows"], selection: Selection) {
  return (
    rows.find((b) => b.id === selection.batch) ??
    rows.find((b) => b.members.some((m) => m.pr === selection.pr)) ??
    rows[0]
  );
}
function memberNumber(
  batch: VisualProps["rows"][number],
  pr: number | undefined,
) {
  return batch.members.find((m) => m.pr === pr)?.pr ?? primaryPull(batch);
}
function SnapshotNotices({
  data,
  batch,
  stale,
  titlesStale,
}: Pick<ContentProps, "data" | "stale"> & {
  batch: Selection["batch"];
  titlesStale: boolean;
}) {
  return (
    <>
      {data.batches.truncated === true || data.trains.truncated === true ? (
        <Banner severity="warning">
          Showing active work and recent history. Older submissions or groups
          may be outside this window.
        </Banner>
      ) : null}
      {titlesStale ? (
        <Banner severity="warning">
          PR titles may be out of date. Revisions come from Merge.
        </Banner>
      ) : null}
      {!stale &&
      batch !== undefined &&
      !data.batches.items.some((b) => b.id === batch) ? (
        <Banner severity="warning">
          This submission is unavailable. Showing the current queue.
        </Banner>
      ) : null}
    </>
  );
}
function Content({
  data,
  selection,
  change,
  readOwners,
  parseGithub,
  scope,
  stale,
  now,
}: ContentProps) {
  const { items } = data.batches;
  const titles = useQuery({
    queryKey: [...queueKey(scope), "titles"],
    queryFn: ({ signal }) => readTitles(signal, parseGithub),
    retry: false,
    gcTime: 0,
    enabled: items.length > 0,
    refetchInterval: 60_000,
  });
  const pulls = titles.data?.pulls ?? new Map();
  const owners = useBatchOwners(scope, items, pulls, readOwners);
  const { filter = "all", q = "", view = "map" } = selection;
  const matching = items.filter((b) => matches(b, pulls, q, owners.get(b.id)));
  const rows = activityRows(
    matching.filter((b) => filter === "all" || group(b) === filter),
    data.trains.items,
  );
  const current = chooseCurrent(rows, selection);
  const ids = new Set(rows.map((b) => b.id));
  const choose: VisualProps["choose"] = (batch, pr, run) => {
    change({ batch, pr, run });
  };
  const visual: VisualProps | undefined = current
    ? {
        rows,
        allRows: items,
        allRuns: data.runs,
        trains: data.trains.items,
        runs: data.runs.filter((r) =>
          r.members.some((m) => ids.has(m.batchId)),
        ),
        selected: current.id,
        pr: memberNumber(current, selection.pr),
        runKey: selection.run,
        pulls,
        owners,
        maxParallelTrains: data.maxParallelTrains,
        now,
        choose,
      }
    : undefined;
  const View = view === "map" ? QueueMap : QueueTimeline;
  if (items.length === 0)
    return (
      <State kind="empty">No pull requests have been submitted to Merge.</State>
    );
  return (
    <>
      <QueueToolbar
        matching={matching}
        filter={filter}
        term={q}
        view={view}
        setFilter={(value) => {
          change({ filter: value, run: undefined });
        }}
        search={(value) => {
          change({ q: value || undefined, run: undefined });
        }}
        changeView={(value) => {
          if (value === "map" || value === "timeline") change({ view: value });
        }}
      />
      <SnapshotNotices
        data={data}
        batch={selection.batch}
        stale={stale}
        titlesStale={titles.data?.stale === true || titles.isRefetchError}
      />
      {visual && current ? (
        <>
          <Summary {...visual} batch={current} asOf={data.asOf} />
          <View {...visual} />
          <History
            {...visual}
            batch={current}
            view={view}
            scope={scope}
            stale={stale}
          />
        </>
      ) : (
        <div className="mq-empty">
          <strong>No matching submissions</strong>
          <Button
            onClick={() => {
              change({ filter: undefined, q: undefined });
            }}
          >
            Clear filters
          </Button>
        </div>
      )}
    </>
  );
}
export default function ActivityPage(props: Props) {
  const scope = useId() + "-" + (props.selection.batch ?? "queue");
  const now = useNow();
  const query = useQuery({
    queryKey: queueKey(scope),
    queryFn: ({ signal }) => readActivity(signal, props.selection.batch),
    gcTime: 0,
    retry: false,
    refetchInterval: 15_000,
    placeholderData: keepPreviousData,
  });
  const data = query.data?.kind === "data" ? query.data.value : null;
  return (
    <main className="merge-queue">
      <title>Merge queue · Hub</title>
      <HeaderBar
        title="Merge queue"
        titleId="main-heading"
        tabs={
          <>
            <span className="mq-origin">
              <GitBranch size={15} aria-hidden />
              main
            </span>
            {data ? (
              <ThroughputChip
                summary={computeThroughputSummary(
                  data.batches.items,
                  data.trains.items,
                  now,
                )}
              />
            ) : null}
          </>
        }
        actions={
          <>
            <span className="mq-readonly">
              <Eye size={14} aria-hidden />
              Read only
            </span>
            <Glossary />
            <Button
              disabled={query.isFetching}
              onClick={() => {
                void query.refetch();
              }}
            >
              <RefreshCw size={14} aria-hidden />
              Refresh
            </Button>
          </>
        }
      />
      <LoadingBlock
        values={{ activity: Loaded.fromQueryOutcome(query) }}
        fallback={<State kind="loading">Loading queue…</State>}
        renderError={(errors) => (
          <State kind="error">{Loaded.messageOf(errors[0].error)}</State>
        )}
      >
        {({ activity }, meta) => (
          <>
            {meta.errors.length > 0 ? (
              <Banner severity="warning" role="status">
                Refresh failed. Showing the last known queue.
              </Banner>
            ) : null}
            <Content
              {...props}
              data={activity}
              scope={scope}
              now={now}
              stale={meta.errors.length > 0 || query.isPlaceholderData}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
