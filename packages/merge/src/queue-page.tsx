import {
  Banner,
  Button,
  HeaderBar,
  SearchField,
  State,
  useSearchShortcut,
} from "@shepherdjerred/console-ui";
import { Loaded, type QueryOutcome } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  MergeListSchema,
  type MergeList,
  type MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { useQuery } from "@tanstack/react-query";
import {
  Columns3,
  Eye,
  FolderGit2,
  GitBranch,
  Rows3,
  ListFilter,
  RefreshCw,
} from "lucide-react";
import { useId, useRef, useState } from "react";
import {
  MergeTrainListSchema,
  type MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import { MergeBoard } from "./board.tsx";
import { MergeListView } from "./list.tsx";
import { MergeTrainsStrip } from "./trains-strip.tsx";
import {
  denied,
  defaultBatch,
  queueKey,
  group,
  groups,
  matches,
  type Group,
  type ParseGithub,
  type Pulls,
} from "./queue-model.ts";
import "./queue.css";

type Metadata = { pulls: Pulls; stale: boolean };
const request = { cache: "no-store", redirect: "error" } as const;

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

async function readTitles(
  signal: AbortSignal,
  parseGithub: ParseGithub,
): Promise<Metadata | null> {
  const response = await fetch("/api/v1/ops/facets/github", {
    ...request,
    signal,
  });
  if ([401, 403, 404].includes(response.status)) return null;
  if (!response.ok) throw new Error("Unable to read PR titles");
  const { data, stale } = parseGithub(await response.json());
  if (!data) return null;
  const pulls = new Map(
    [...data.merged7d, ...data.openPrs].map((pull) => [pull.number, pull]),
  );
  return { pulls, stale };
}

const categories: Group[] = ["all", "attention", "waiting", "finished"];
type View = "board" | "list";

function Toolbar({
  matching,
  filter,
  term,
  view,
  setFilter,
  search,
  changeView,
}: {
  matching: MergeStatus[];
  filter: Group;
  term: string;
  view: View;
  setFilter: (group: Group) => void;
  search: (value: string) => void;
  changeView: (view: View) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  useSearchShortcut(field);
  return (
    <div className="mq-toolbar">
      <div role="group" aria-label="Filter batches" className="mq-filters">
        {categories.map((category) => (
          <button
            type="button"
            key={category}
            aria-pressed={filter === category}
            data-group={category}
            onClick={() => {
              setFilter(category);
            }}
          >
            {groups[category]}{" "}
            <span>
              {category === "all"
                ? matching.length
                : matching.filter((batch) => group(batch) === category).length}
            </span>
          </button>
        ))}
      </div>
      <div className="mq-tools">
        <div className="mq-search">
          <SearchField
            label="Search batches"
            ref={field}
            aria-keyshortcuts="/"
            placeholder="Search batches"
            title="Find a batch by PR, title, branch or ID"
            value={term}
            onChange={(event) => {
              search(event.target.value);
            }}
            onKeyDown={(event) => {
              if (event.key === "Escape") search("");
            }}
          />
          {term === "" ? <kbd aria-hidden>/</kbd> : null}
        </div>
        <div className="mq-switch" role="group" aria-label="Queue view">
          <button
            type="button"
            aria-pressed={view === "board"}
            onClick={() => {
              changeView("board");
            }}
          >
            <Columns3 aria-hidden size={14} />
            Board
          </button>
          <button
            type="button"
            aria-pressed={view === "list"}
            onClick={() => {
              changeView("list");
            }}
          >
            <Rows3 aria-hidden size={14} />
            List
          </button>
        </div>
      </div>
    </div>
  );
}

function Queue({
  items,
  truncated,
  parseGithub,
  stale,
  scope,
}: MergeList & { parseGithub: ParseGithub; stale: boolean; scope: string }) {
  const [selected, select] = useState(() => defaultBatch(items));
  const [expanded, expand] = useState<string | null>(null);
  const [view, setView] = useState<View>("board");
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
  const trains = useQuery({
    queryKey: [...queueKey(scope), "trains"],
    queryFn: ({ signal }) => readTrains(signal),
    retry: false,
    gcTime: 0,
    refetchInterval: 15_000,
  });
  const pulls: Pulls = titles.data?.pulls ?? new Map();
  const matching = items.filter((batch) => matches(batch, pulls, term));
  const rows = matching.filter(
    (batch) => filter === "all" || group(batch) === filter,
  );
  const chosen = rows.some((row) => row.id === selected)
    ? selected
    : defaultBatch(rows);
  if (selected !== chosen) select(chosen);
  if (expanded !== null && !rows.some((row) => row.id === expanded))
    expand(null);

  function details(id: string | null) {
    if (id !== null) select(id);
    expand(id);
  }
  function changeView(next: View) {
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
  if (items.length === 0)
    return (
      <State kind="empty">No pull requests have been submitted to Merge.</State>
    );
  const shared = { items: rows, selectedId: chosen, onSelect: select, pulls };
  return (
    <>
      {truncated === true ? (
        <Banner severity="warning">
          Showing the first 200 batches, active work first.
        </Banner>
      ) : null}
      <MergeTrainsStrip trains={trains.data ?? []} />
      <Toolbar
        matching={matching}
        filter={filter}
        term={term}
        view={view}
        setFilter={setFilter}
        search={search}
        changeView={changeView}
      />
      {titles.data?.stale === true || titles.isRefetchError ? (
        <Banner severity="warning">
          PR titles may be out of date. Batch revisions come from Merge.
        </Banner>
      ) : null}
      {rows.length === 0 ? (
        <div className="mq-empty">
          <ListFilter aria-hidden />
          <strong>No matching batches</strong>
          <Button
            onClick={() => {
              search("");
              setFilter("all");
            }}
          >
            Clear filters
          </Button>
        </div>
      ) : view === "board" ? (
        <MergeBoard {...shared} onDetails={openDetails} />
      ) : (
        <MergeListView
          {...shared}
          scope={scope}
          stale={stale}
          expandedId={expanded}
          onExpand={details}
        />
      )}
    </>
  );
}

export default function MergePage({
  parseGithub,
}: {
  parseGithub: ParseGithub;
}) {
  const scope = useId();
  const query = useQuery({
    queryKey: queueKey(scope),
    queryFn: ({ signal }) => readBatches(signal),
    gcTime: 0,
    refetchInterval: 15_000,
    retry: false,
  });
  return (
    <main className="merge-queue">
      <title>Merge queue · Hub</title>
      <HeaderBar
        title="Merge queue"
        tabs={
          <span className="mq-origin">
            <FolderGit2 aria-hidden size={15} /> monorepo <span>/</span>
            <GitBranch aria-hidden size={14} /> main
          </span>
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
              scope={scope}
              parseGithub={parseGithub}
              stale={meta.errors.length > 0}
            />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
