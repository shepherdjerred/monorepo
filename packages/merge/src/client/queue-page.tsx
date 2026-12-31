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
  MergeListSchema,
  type MergeList,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { useQuery } from "@tanstack/react-query";
import { Eye, FolderGit2, GitBranch, RefreshCw } from "lucide-react";
import { useId, useState } from "react";
import { z } from "zod";
import {
  MergeTrainListSchema,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  QueueContent,
  QueueToolbar,
  ThroughputChip,
  type QueueView,
} from "./queue-header.tsx";
import { MergeTrainsStrip } from "./trains-strip.tsx";
import {
  computeThroughputSummary,
  denied,
  defaultBatch,
  queueKey,
  group,
  matches,
  type BatchOwners,
  type Group,
  type ParseGithub,
  type Pulls,
  type ReadBatchOwners,
} from "./queue-model.ts";
import { mergeSelection } from "./selection.ts";
import "./queue.css";

type Metadata = { pulls: Pulls; stale: boolean };
const request = { cache: "no-store", redirect: "error" } as const;
const EMPTY_OWNERS: BatchOwners = new Map();

async function readBatches(
  signal: AbortSignal,
): Promise<QueryOutcome<MergeList>> {
  const response = await fetch("/api/merge/v1", { ...request, signal });
  if (response.status === 404)
    return {
      kind: "unavailable",
      error: "Merge is not configured on this Hub.",
    };
  if (response.status === 401 || response.status === 403) return denied;
  if (!response.ok) throw new Error("Hub could not load the merge queue.");
  return { kind: "data", value: MergeListSchema.parse(await response.json()) };
}

async function readTrains(
  signal: AbortSignal,
): Promise<readonly MergeTrainStatus[]> {
  const response = await fetch("/api/merge/v1/trains", { ...request, signal });
  if (!response.ok) return [];
  return MergeTrainListSchema.parse(await response.json()).items;
}

export async function readTitles(
  signal: AbortSignal,
  parseGithub: ParseGithub,
): Promise<Metadata | null> {
  const response = await fetch("/api/v1/ops/facets/github", {
    ...request,
    signal,
  });
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error("Unable to read PR titles");
  const { data, stale } = parseGithub(
    z.record(z.string(), z.unknown()).parse(await response.json()),
  );
  if (!data) return null;
  const pulls = new Map(
    [...data.merged7d, ...data.openPrs].map((pull) => [pull.number, pull]),
  );
  return { pulls, stale };
}

function resolveKnownTrainId(
  trainId: string | null,
  trains: readonly MergeTrainStatus[],
): string | null {
  if (trainId === null) return null;
  return trains.some((train) => train.id === trainId) ? trainId : null;
}

export function useBatchOwners(
  scope: string,
  items: readonly MergeStatus[],
  pulls: Pulls,
  readOwners: ReadBatchOwners | undefined,
): BatchOwners {
  const activeBatchKey = items
    .filter((batch) => !batch.terminal)
    .map((batch) => `${batch.id}:${String(batch.revision)}`)
    .join(",");
  const ownersQuery = useQuery({
    queryKey: [...queueKey(scope), "owners", activeBatchKey, pulls.size],
    queryFn: ({ signal }) =>
      readOwners === undefined
        ? Promise.resolve(null)
        : readOwners(items, pulls, signal),
    retry: false,
    gcTime: 0,
    enabled: readOwners !== undefined && activeBatchKey.length > 0,
    refetchInterval: 30_000,
  });
  return ownersQuery.data ?? EMPTY_OWNERS;
}

function Queue({
  items,
  trains,
  truncated,
  parseGithub,
  readOwners,
  stale,
  scope,
}: MergeList & {
  trains: readonly MergeTrainStatus[];
  parseGithub: ParseGithub;
  readOwners?: ReadBatchOwners | undefined;
  stale: boolean;
  scope: string;
}) {
  const { selected, selectedTrainId, selectBatch, selectTrain } =
    mergeSelection.use(items, defaultBatch(items));
  const [expanded, expand] = useState<string | null>(null);
  const [filterTrainId, setFilterTrainId] = useState<string | null>(null);
  const [view, setView] = useState<QueueView>("board");
  const [filter, setFilter] = useState<Group>("all");
  const [term, search] = useState("");
  const titles = useQuery({
    queryKey: [...queueKey(scope), "titles"],
    queryFn: ({ signal }) => readTitles(signal, parseGithub),
    retry: false,
    gcTime: 0,
    enabled: items.length > 0,
    refetchInterval: 60_000,
  });
  const pulls: Pulls = titles.data?.pulls ?? new Map();
  const owners = useBatchOwners(scope, items, pulls, readOwners);
  const activeFilterTrain = resolveKnownTrainId(filterTrainId, trains);
  const activeSelectedTrain = resolveKnownTrainId(selectedTrainId, trains);
  const matching = items.filter(
    (batch) =>
      (activeFilterTrain === null || batch.trainId === activeFilterTrain) &&
      matches(batch, pulls, term, owners.get(batch.id)),
  );
  const rows = matching.filter(
    (batch) => filter === "all" || group(batch) === filter,
  );
  const chosen = rows.some((row) => row.id === selected)
    ? selected
    : defaultBatch(rows);
  const activeExpanded =
    expanded !== null && rows.some((row) => row.id === expanded)
      ? expanded
      : null;

  function details(id: string | null) {
    if (id !== null) selectBatch(id);
    expand(id);
  }
  function changeView(next: QueueView) {
    if (next === view) return;
    setView(next);
    if (next === "list") expand(chosen);
  }
  function openDetails(id: string) {
    details(id);
    setView("list");
    requestAnimationFrame(() => {
      document.querySelector<HTMLElement>("#mq-list-" + id)?.focus();
    });
  }
  function focusBatchFromTrain(batchId: string) {
    selectBatch(batchId);
    if (view === "list") expand(batchId);
    requestAnimationFrame(() => {
      const prefix = view === "list" ? "#mq-list-" : "#mq-board-";
      document.querySelector<HTMLElement>(prefix + batchId)?.focus();
    });
  }
  function toggleFilterTrain(trainId: string) {
    setFilterTrainId((current) => (current === trainId ? null : trainId));
  }
  if (items.length === 0) {
    return (
      <State kind="empty">No pull requests have been submitted to Merge.</State>
    );
  }
  return (
    <>
      {truncated === true ? (
        <Banner severity="warning">
          Showing the first 200 batches, active work first.
        </Banner>
      ) : null}
      <MergeTrainsStrip
        trains={trains}
        selectedTrainId={activeSelectedTrain}
        filterTrainId={activeFilterTrain}
        pulls={pulls}
        onSelectTrain={selectTrain}
        onToggleFilterTrain={toggleFilterTrain}
        onSelectBatch={focusBatchFromTrain}
      />
      <QueueToolbar
        matching={matching}
        filter={filter}
        term={term}
        view={view}
        setFilter={setFilter}
        search={search}
        changeView={(value) => {
          if (value === "board" || value === "list") changeView(value);
        }}
      />
      {titles.data?.stale === true || titles.isRefetchError ? (
        <Banner severity="warning">
          PR titles may be out of date. Batch revisions come from Merge.
        </Banner>
      ) : null}
      <QueueContent
        view={view}
        rows={rows}
        trains={trains}
        selectedTrainId={activeSelectedTrain}
        chosen={chosen}
        expanded={activeExpanded}
        pulls={pulls}
        owners={owners}
        scope={scope}
        stale={stale}
        onSelect={selectBatch}
        onSelectTrain={(id) => {
          selectTrain(activeSelectedTrain === id ? null : id);
        }}
        onDetails={openDetails}
        onExpand={details}
        onClearFilters={() => {
          search("");
          setFilter("all");
          setFilterTrainId(null);
        }}
      />
    </>
  );
}

export default function MergePage({
  parseGithub,
  readOwners,
}: {
  parseGithub: ParseGithub;
  readOwners?: ReadBatchOwners | undefined;
}) {
  const scope = useId();
  const now = useNow();
  const query = useQuery({
    queryKey: queueKey(scope),
    queryFn: ({ signal }) => readBatches(signal),
    gcTime: 0,
    refetchInterval: 15_000,
    retry: false,
  });
  const trainsQuery = useQuery({
    queryKey: [...queueKey(scope), "trains"],
    queryFn: ({ signal }) => readTrains(signal),
    retry: false,
    gcTime: 0,
    refetchInterval: 15_000,
  });
  const loadedBatches =
    query.data?.kind === "data" ? query.data.value.items : null;
  const loadedTrains = trainsQuery.data ?? [];
  const throughput =
    loadedBatches === null
      ? null
      : computeThroughputSummary(loadedBatches, loadedTrains, now);
  return (
    <main className="merge-queue">
      <title>Merge queue · Hub</title>
      <HeaderBar
        title="Merge queue"
        tabs={
          <>
            <span className="mq-origin">
              <FolderGit2 aria-hidden size={15} /> monorepo <span>/</span>
              <GitBranch aria-hidden size={14} /> main
            </span>
            {throughput === null ? null : (
              <ThroughputChip summary={throughput} />
            )}
          </>
        }
        titleId="main-heading"
        actions={
          <>
            <span className="mq-readonly">
              <Eye aria-hidden size={14} /> Read only
            </span>
            <Button
              disabled={query.isFetching}
              onClick={() => {
                void query.refetch();
                void trainsQuery.refetch();
              }}
            >
              <RefreshCw aria-hidden size={14} /> Refresh
            </Button>
          </>
        }
      />
      <LoadingBlock
        values={{ batches: Loaded.fromQueryOutcome(query) }}
        fallback={<State kind="loading">Loading batches…</State>}
        renderError={(errors) => (
          <State kind="error">{Loaded.messageOf(errors[0].error)}</State>
        )}
      >
        {({ batches }, meta) => (
          <>
            {meta.errors.length > 0 ? (
              <Banner severity="warning" role="status">
                Refresh failed. Showing the last known queue.
              </Banner>
            ) : null}
            <Queue
              {...batches}
              trains={loadedTrains}
              scope={scope}
              parseGithub={parseGithub}
              readOwners={readOwners}
              stale={meta.errors.length > 0}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
