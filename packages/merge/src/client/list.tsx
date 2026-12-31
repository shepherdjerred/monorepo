import { RelativeTime } from "@shepherdjerred/console-ui";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { githubPullRequestLink } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ArrowUpRight,
  Check,
  ChevronRight,
  CircleAlert,
  CircleDashed,
  CircleX,
  Clock3,
  GitMerge,
  GitPullRequest,
  Layers,
  LoaderCircle,
  Minus,
} from "lucide-react";
import { Fragment, type KeyboardEvent } from "react";
import { BatchOwnerChip } from "./flow.tsx";
import { Inspector } from "./inspector.tsx";
import {
  group,
  groupBatchesByTrain,
  phaseStatus,
  primaryPull,
  statusText,
  trainStateTone,
  type BatchOwnerInfo,
  type BatchOwners,
  type Pulls,
} from "./queue-model.ts";
import "./list.css";

type ListProps = {
  items: MergeStatus[];
  trains?: readonly MergeTrainStatus[] | undefined;
  selectedTrainId?: string | null | undefined;
  selectedId: string | null;
  expandedId: string | null;
  onSelect: (id: string) => void;
  onExpand: (id: string | null) => void;
  onSelectTrain?: ((id: string) => void) | undefined;
  pulls: Pulls;
  owners?: BatchOwners | undefined;
  scope: string;
  stale: boolean;
};
const stages = [
  ["checks", "PR checks"],
  ["merge", "Merge"],
  ["main", "Main CI"],
] as const;
const stageGlyph = {
  done: Check,
  attention: CircleAlert,
  active: LoaderCircle,
  pending: CircleDashed,
  cancelled: Minus,
};
function Stages({ batch }: { batch: MergeStatus }) {
  return (
    <>
      {stages.map(([phase, name]) => {
        const status = phaseStatus(batch, phase);
        const Glyph = stageGlyph[status];
        return (
          <td key={phase} className="mq-list-step">
            <span className="mq-list-node" data-step={status}>
              <Glyph size={15} aria-hidden />
            </span>
            <span className="mq-list-stage-name">{name}</span>
            <span className="ui-sr-only"> {status}</span>
          </td>
        );
      })}
    </>
  );
}

const kinds = {
  single: "Single PR",
  atomic: "Atomic stack",
  automatic: "Automatic stack",
};
function Subject({
  batch,
  pulls,
  owner,
}: {
  batch: MergeStatus;
  pulls: Pulls;
  owner: BatchOwnerInfo | undefined;
}) {
  const pr = primaryPull(batch);
  const meta = pulls.get(pr);
  const Glyph = batch.mode === "single" ? GitPullRequest : Layers;
  return (
    <td className="mq-list-topic">
      <a
        className="mq-list-title"
        href={githubPullRequestLink(pr).url}
        target="_blank"
        rel="noreferrer"
      >
        <span>#{pr}</span> {meta?.title ?? "View pull request"}
      </a>
      <div className="mq-list-meta">
        <Glyph size={14} aria-hidden />
        {kinds[batch.mode]}
        {batch.members.length > 1
          ? " · " + String(batch.members.length) + " PRs"
          : null}
        {batch.trainId === undefined ? null : (
          <span className="mq-batch-train-chip">{batch.trainId}</span>
        )}
        {meta ? " · " + meta.authorLogin : null}
        <BatchOwnerChip batch={batch} owner={owner} />
      </div>
    </td>
  );
}

function statusNote(batch: MergeStatus) {
  if (batch.queuePosition !== null)
    return "Position " + String(batch.queuePosition);
  if (batch.mainPipeline) return "Main CI · " + batch.mainPipeline.status;
  if (batch.state === "needs-action" && batch.affectedPr !== undefined)
    return "Check PR #" + String(batch.affectedPr);
  return batch.reason;
}
function Status({ batch }: { batch: MergeStatus }) {
  const Glyph =
    group(batch) === "attention"
      ? CircleAlert
      : {
          cancelled: CircleX,
          merged: GitMerge,
          queued: Clock3,
          landed: Clock3,
          checking: LoaderCircle,
          dispatching: LoaderCircle,
          reconciling: LoaderCircle,
          ready: Clock3,
          unknown: CircleAlert,
          "needs-action": CircleAlert,
        }[batch.state];
  const note = statusNote(batch);
  return (
    <td className="mq-list-status">
      <span className="mq-line">
        <Glyph size={15} aria-hidden />
        {statusText(batch)}
      </span>
      {note === null ? null : <small>{note}</small>}
    </td>
  );
}

function evidence(batch: MergeStatus) {
  const proof = batch.mainPipeline;
  const main = proof?.url ?? proof?.urls[0];
  if (main !== undefined)
    return {
      href: main,
      label: "Main CI",
      id: proof?.url === main ? proof.id : undefined,
    };
  if (batch.pipelineUrl !== undefined) {
    const id = /\/pipeline\/(\d+)\/?$/u.exec(
      new URL(batch.pipelineUrl).pathname,
    )?.[1];
    return { href: batch.pipelineUrl, label: "PR CI", id };
  }
  return {
    href: githubPullRequestLink(primaryPull(batch)).url,
    label: "Pull request",
    id: undefined,
  };
}

function Links({ batch }: { batch: MergeStatus }) {
  const { href, label, id } = evidence(batch);
  return (
    <td className="mq-list-links">
      <a href={href} target="_blank" rel="noreferrer">
        {label}
        {id === undefined ? null : " #" + String(id)}
        <ArrowUpRight size={13} aria-hidden />
        <span className="ui-sr-only"> for {batch.id}</span>
      </a>
      <RelativeTime value={batch.updatedAt} />
    </td>
  );
}

function focusBatch(id: string) {
  document.querySelector<HTMLElement>("#mq-list-" + id)?.focus();
}

function move(
  event: KeyboardEvent<HTMLButtonElement>,
  index: number,
  props: ListProps,
) {
  const target = {
    ArrowDown: index + 1,
    ArrowUp: index - 1,
    Home: 0,
    End: props.items.length - 1,
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  const next = props.items[target];
  if (!next) return;
  props.onSelect(next.id);
  focusBatch(next.id);
}

function Batch({
  batch,
  index,
  list,
}: {
  batch: MergeStatus;
  index: number;
  list: ListProps;
}) {
  const { id } = batch;
  const open = list.expandedId === id;
  const details = "mq-details-" + id;
  return (
    <tbody
      data-group={group(batch)}
      data-muted={
        batch.state === "cancelled" ||
        batch.state === "landed" ||
        batch.state === "queued"
      }
      data-expanded={open}
      onKeyDown={(event) => {
        if (open && event.key === "Escape") {
          event.preventDefault();
          list.onExpand(null);
          focusBatch(id);
        }
      }}
    >
      <tr className="mq-list-summary">
        <th scope="row">
          <button
            className="mq-list-toggle"
            type="button"
            id={"mq-list-" + id}
            aria-describedby={"mq-attempt-" + id}
            aria-expanded={open}
            aria-controls={open ? details : undefined}
            tabIndex={
              id === list.selectedId ||
              (index === 0 && list.selectedId === null)
                ? 0
                : -1
            }
            onKeyDown={(event) => {
              move(event, index, list);
            }}
            onClick={() => {
              list.onSelect(id);
              list.onExpand(open ? null : id);
            }}
          >
            <ChevronRight size={15} aria-hidden />
            <b>{id}</b>
            <span className="ui-sr-only"> details</span>
          </button>
          <small id={"mq-attempt-" + id}>Attempt {batch.attempt}</small>
        </th>
        <Subject
          batch={batch}
          pulls={list.pulls}
          owner={list.owners?.get(batch.id)}
        />
        <Status batch={batch} />
        <Stages batch={batch} />
        <Links batch={batch} />
      </tr>
      {open ? (
        <tr className="mq-list-detail" id={details}>
          <td colSpan={7}>
            <Inspector
              batch={batch}
              pulls={list.pulls}
              owner={list.owners?.get(batch.id)}
              scope={list.scope}
              stale={list.stale}
            />
          </td>
        </tr>
      ) : null}
    </tbody>
  );
}

export function MergeListView(props: ListProps) {
  const trainsById = new Map(
    (props.trains ?? []).map((train) => [train.id, train]),
  );
  const grouped = groupBatchesByTrain(props.items);
  const indexById = new Map(
    props.items.map((batch, index) => [batch.id, index]),
  );

  return (
    <table className="mq-list-table" aria-label="Merge batches">
      <colgroup>
        <col className="mq-col-batch" />
        <col />
        <col className="mq-col-status" />
        <col span={3} className="mq-col-phase" />
        <col className="mq-col-links" />
      </colgroup>
      <thead>
        <tr>
          <th scope="col">Batch</th>
          <th scope="col">Pull requests</th>
          <th scope="col">Status</th>
          {stages.map(([phase, label]) => (
            <th scope="col" key={phase}>
              {label}
            </th>
          ))}
          <th scope="col">Evidence</th>
        </tr>
      </thead>
      {grouped.map((entry) => {
        if (entry.kind === "standalone") {
          const { batch } = entry;
          return (
            <Batch
              key={batch.id}
              batch={batch}
              index={indexById.get(batch.id) ?? 0}
              list={props}
            />
          );
        }
        const train = trainsById.get(entry.trainId);
        const isTrainSelected = props.selectedTrainId === entry.trainId;
        return (
          <Fragment key={entry.trainId}>
            <tbody
              className="mq-list-train-group"
              data-train-selected={isTrainSelected}
            >
              <tr>
                <th colSpan={7} scope="rowgroup">
                  <div className="mq-list-train-bar">
                    <button
                      type="button"
                      className="mq-list-train-btn"
                      onClick={() => {
                        props.onSelectTrain?.(entry.trainId);
                      }}
                    >
                      <GitMerge size={13} aria-hidden />
                      <span>{entry.trainId}</span>
                      {train === undefined ? null : (
                        <span
                          className="mq-train-phase"
                          data-tone={trainStateTone(train.state)}
                        >
                          {train.state}
                        </span>
                      )}
                    </button>
                    <span>
                      {entry.batches.length} batch
                      {entry.batches.length === 1 ? "" : "es"}
                    </span>
                  </div>
                </th>
              </tr>
            </tbody>
            {entry.batches.map((batch) => (
              <Batch
                key={batch.id}
                batch={batch}
                index={indexById.get(batch.id) ?? 0}
                list={props}
              />
            ))}
          </Fragment>
        );
      })}
    </table>
  );
}
