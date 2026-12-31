import {
  Button,
  SearchField,
  useSearchShortcut,
} from "@shepherdjerred/console-ui";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { Activity, Columns3, Layers, ListFilter, Rows3 } from "lucide-react";
import { useRef } from "react";
import { MergeBoard } from "./board.tsx";
import { MergeListView } from "./list.tsx";
import {
  group,
  groups,
  type BatchOwners,
  type Group,
  type Pulls,
  type ThroughputSummary,
} from "./queue-model.ts";

const categories: Group[] = ["all", "attention", "waiting", "finished"];
export type QueueView = "board" | "list";

export function QueueToolbar({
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
  view: QueueView | "map" | "timeline";
  setFilter: (group: Group) => void;
  search: (value: string) => void;
  changeView: (view: QueueView | "map" | "timeline") => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const visual = view === "map" || view === "timeline";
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
            aria-pressed={view === "board" || view === "map"}
            onClick={() => {
              changeView(visual ? "map" : "board");
            }}
          >
            <Columns3 aria-hidden size={14} />
            {visual ? "Map" : "Board"}
          </button>
          <button
            type="button"
            aria-pressed={view === "list" || view === "timeline"}
            onClick={() => {
              changeView(visual ? "timeline" : "list");
            }}
          >
            <Rows3 aria-hidden size={14} />
            {visual ? "Timeline" : "List"}
          </button>
        </div>
      </div>
    </div>
  );
}

export function ThroughputChip({ summary }: { summary: ThroughputSummary }) {
  return (
    <div className="mq-throughput" aria-label="Merge throughput summary">
      <span className="mq-throughput-item">
        <Activity size={13} aria-hidden />
        <b>{summary.prsPerHour}</b>{" "}
        {summary.prsPerHour === 1 ? "PR/hr" : "PRs/hr"}
        <span>({summary.windowLabel})</span>
      </span>
      <span className="mq-throughput-sep" aria-hidden>
        ·
      </span>
      <span className="mq-throughput-item">
        <Layers size={13} aria-hidden />
        {summary.activeTrainCount > 0 ? (
          <>
            <b>{summary.activeTrainCount}</b> active train
            {summary.activeTrainCount === 1 ? "" : "s"} (
            {summary.activeTrainBatchDepth} batch
            {summary.activeTrainBatchDepth === 1 ? "" : "es"} ·{" "}
            {summary.activeTrainPrDepth} PR
            {summary.activeTrainPrDepth === 1 ? "" : "s"})
          </>
        ) : (
          <>
            <b>{summary.queuedBatchCount}</b> in queue
          </>
        )}
      </span>
    </div>
  );
}

export function QueueContent({
  view,
  rows,
  trains,
  selectedTrainId,
  chosen,
  expanded,
  pulls,
  owners,
  scope,
  stale,
  onSelect,
  onSelectTrain,
  onDetails,
  onExpand,
  onClearFilters,
}: {
  view: QueueView;
  rows: MergeStatus[];
  trains: readonly MergeTrainStatus[];
  selectedTrainId: string | null;
  chosen: string | null;
  expanded: string | null;
  pulls: Pulls;
  owners: BatchOwners;
  scope: string;
  stale: boolean;
  onSelect: (id: string) => void;
  onSelectTrain: (id: string) => void;
  onDetails: (id: string) => void;
  onExpand: (id: string | null) => void;
  onClearFilters: () => void;
}) {
  if (rows.length === 0) {
    return (
      <div className="mq-empty">
        <ListFilter aria-hidden />
        <strong>No matching batches</strong>
        <Button onClick={onClearFilters}>Clear filters</Button>
      </div>
    );
  }
  const shared = {
    items: rows,
    trains,
    selectedTrainId,
    selectedId: chosen,
    onSelect,
    onSelectTrain,
    pulls,
    owners,
  };
  return view === "board" ? (
    <MergeBoard {...shared} onDetails={onDetails} />
  ) : (
    <MergeListView
      {...shared}
      scope={scope}
      stale={stale}
      expandedId={expanded}
      onExpand={onExpand}
    />
  );
}
