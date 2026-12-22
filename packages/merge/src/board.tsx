import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { githubPullRequestLink } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ArrowUpRight,
  CheckCheck,
  ChevronRight,
  CircleAlert,
  CircleCheck,
  CircleX,
  Clock3,
  GitMerge,
  GitPullRequest,
  Layers,
  LoaderCircle,
  SquareTerminal,
} from "lucide-react";
import type { KeyboardEvent } from "react";
import {
  BatchOwnerChip,
  MergeFlow,
  modeLabel,
  previewMembers,
} from "./flow.tsx";
import {
  group,
  groupBatchesByTrain,
  statusText,
  trainStateTone,
  type BatchOwnerInfo,
  type BatchOwners,
  type Pulls,
} from "./queue-model.ts";
import "./board.css";

type BoardProps = {
  items: MergeStatus[];
  trains?: readonly MergeTrainStatus[] | undefined;
  selectedTrainId?: string | null | undefined;
  selectedId: string | null;
  pulls: Pulls;
  owners?: BatchOwners | undefined;
  onSelect: (id: string) => void;
  onDetails: (id: string) => void;
  onSelectTrain?: ((id: string) => void) | undefined;
};
const lanes = [
  { id: "attention", name: "Needs action", icon: CircleAlert },
  { id: "waiting", name: "Waiting", icon: Clock3 },
  { id: "landing", name: "Landing", icon: GitMerge },
  { id: "finished", name: "Done", icon: CircleCheck },
] as const;

function lane(batch: MergeStatus) {
  if (batch.needsAction) return "attention";
  return batch.state === "dispatching" ||
    batch.state === "reconciling" ||
    batch.state === "landed"
    ? "landing"
    : group(batch);
}

function Members({ batch, pulls }: { batch: MergeStatus; pulls: Pulls }) {
  return (
    <ol className="mq-board-prs" aria-label={"Pull requests in " + batch.id}>
      {previewMembers(batch).map((member, index) => {
        if (typeof member === "number")
          return (
            <li key={"gap-" + String(index)}>
              <Layers size={14} aria-hidden />
              <span>{member} more</span>
            </li>
          );
        const { pr, headSha } = member;
        const title = pulls.get(pr)?.title;
        const problem = batch.needsAction && batch.affectedPr === pr;
        const Icon = problem ? CircleX : GitPullRequest;
        return (
          <li key={pr} data-problem={problem}>
            <Icon aria-hidden size={14} />
            <div>
              <a
                href={githubPullRequestLink(pr).url}
                target="_blank"
                rel="noreferrer"
              >
                <b>#{pr}</b>
                <code title={headSha}>{headSha.slice(0, 7)}</code>
                <ArrowUpRight size={12} aria-hidden />
              </a>
              {title === undefined ? null : <p title={title}>{title}</p>}
            </div>
          </li>
        );
      })}
    </ol>
  );
}

function Summary({ batch }: { batch: MergeStatus }) {
  const proof = batch.mainPipeline;
  if (group(batch) === "attention") {
    const issue =
      batch.affectedPr === undefined
        ? statusText(batch)
        : "Check PR #" + String(batch.affectedPr);
    return (
      <div className="mq-board-problem">
        <strong>{issue}</strong>
        <p>{proof?.reason ?? batch.reason}</p>
      </div>
    );
  }
  if (proof?.status === "success")
    return (
      <div className="mq-board-note">
        <CheckCheck size={15} aria-hidden /> Main CI passed
      </div>
    );
  const waiting = batch.state === "queued" && batch.reason !== null;
  const Icon =
    batch.state === "cancelled"
      ? CircleX
      : lane(batch) === "landing"
        ? LoaderCircle
        : Clock3;
  return (
    <div className="mq-board-note">
      <Icon size={15} aria-hidden />
      <span>{waiting ? batch.reason : statusText(batch)}</span>
    </div>
  );
}

function Evidence({ batch }: { batch: MergeStatus }) {
  const main = batch.mainPipeline;
  const url = main?.url ?? main?.urls[0] ?? batch.pipelineUrl;
  if (url === undefined) return null;
  const isMain = main?.url !== undefined || (main?.urls.length ?? 0) > 0;
  const name = isMain ? "Main CI" : "CI";
  const number = isMain ? main?.id : /\/pipeline\/(\d+)$/u.exec(url)?.[1];
  return (
    <a href={url} target="_blank" rel="noreferrer">
      <SquareTerminal size={14} aria-hidden /> {name}
      {number === undefined ? "" : " #" + String(number)}{" "}
      <ArrowUpRight size={13} aria-hidden />
    </a>
  );
}

type BatchProps = Pick<BoardProps, "pulls" | "onSelect" | "onDetails"> & {
  batch: MergeStatus;
  owner: BatchOwnerInfo | undefined;
  selected: boolean;
  trainHighlighted: boolean;
  navigate: (event: KeyboardEvent<HTMLButtonElement>) => void;
};

function Batch({
  batch,
  owner,
  pulls,
  selected,
  trainHighlighted,
  onSelect,
  onDetails,
  navigate,
}: BatchProps) {
  const Mode = batch.members.length > 1 ? Layers : GitPullRequest;
  const count =
    batch.members.length > 1 ? String(batch.members.length) + " PRs" : null;
  return (
    <article
      className="mq-board-card"
      data-selected={selected}
      data-train-highlighted={trainHighlighted}
      data-closed={batch.state === "cancelled"}
    >
      <header>
        <h3>
          <button
            type="button"
            id={"mq-board-" + batch.id}
            className="mq-board-select"
            aria-label={"Select " + batch.id}
            aria-pressed={selected}
            aria-controls="mq-board-flow"
            onKeyDown={navigate}
            onClick={() => {
              onSelect(batch.id);
              const diagram =
                document.querySelector<HTMLElement>("#mq-board-flow");
              if (
                diagram &&
                diagram.getBoundingClientRect().top <
                  Number.parseFloat(
                    getComputedStyle(diagram).scrollMarginBlockStart,
                  )
              ) {
                diagram.focus({ preventScroll: true });
                diagram.scrollIntoView({ block: "nearest" });
              }
            }}
          >
            {batch.id}
          </button>
        </h3>
        <small>
          {batch.queuePosition === null
            ? count
            : "Position " + String(batch.queuePosition)}
        </small>
      </header>
      <div>
        <div className="mq-board-meta">
          <Mode size={14} aria-hidden />
          {modeLabel[batch.mode]} · Attempt {batch.attempt}
          {batch.trainId === undefined ? null : (
            <span className="mq-batch-train-chip">{batch.trainId}</span>
          )}
        </div>
        {owner === undefined || batch.terminal ? null : (
          <div className="mq-board-owner">
            <BatchOwnerChip batch={batch} owner={owner} />
          </div>
        )}
        <Members batch={batch} pulls={pulls} />
        <Summary batch={batch} />
      </div>
      <footer>
        <Evidence batch={batch} />
        <button
          type="button"
          onClick={() => {
            onDetails(batch.id);
          }}
          aria-label={"Details for " + batch.id}
        >
          Details <ChevronRight size={14} aria-hidden />
        </button>
      </footer>
    </article>
  );
}

function move(
  event: KeyboardEvent<HTMLButtonElement>,
  rows: MergeStatus[],
  index: number,
  select: BoardProps["onSelect"],
) {
  const target = {
    ArrowLeft: index - 1,
    ArrowRight: index + 1,
    ArrowUp: index - 1,
    ArrowDown: index + 1,
    Home: 0,
    End: rows.length - 1,
  }[event.key];
  if (target === undefined) return;
  event.preventDefault();
  const next = rows[target];
  if (next === undefined) return;
  select(next.id);
  document.querySelector<HTMLElement>("#mq-board-" + next.id)?.focus();
}

export function MergeBoard({
  items,
  trains = [],
  selectedTrainId = null,
  pulls,
  owners,
  selectedId,
  onSelect,
  onDetails,
  onSelectTrain,
}: BoardProps) {
  const current = items.find((batch) => batch.id === selectedId) ?? items[0];
  if (current === undefined) return null;
  const trainsById = new Map(trains.map((train) => [train.id, train]));
  const columns = lanes.map((column) => ({
    ...column,
    batches: items.filter((batch) => lane(batch) === column.id),
  }));
  const rows = columns.flatMap((column) => column.batches);
  return (
    <div id="mq-board">
      <MergeFlow batch={current} />
      <div className="mq-board-lanes">
        {columns.map(({ id, name, icon, batches }) => {
          const Glyph = icon;
          const grouped = groupBatchesByTrain(batches);
          return (
            <section
              key={id}
              className="mq-board-lane"
              data-lane={id}
              aria-label={name}
            >
              <div className="mq-board-heading">
                <Glyph size={16} aria-hidden />
                <h2>{name}</h2>
                <span>{batches.length}</span>
              </div>
              {grouped.map((entry) => {
                if (entry.kind === "standalone") {
                  const { batch } = entry;
                  return (
                    <Batch
                      key={batch.id}
                      batch={batch}
                      owner={owners?.get(batch.id)}
                      selected={batch.id === current.id}
                      trainHighlighted={false}
                      pulls={pulls}
                      onSelect={onSelect}
                      onDetails={onDetails}
                      navigate={(event) => {
                        move(event, rows, rows.indexOf(batch), onSelect);
                      }}
                    />
                  );
                }
                const train = trainsById.get(entry.trainId);
                const isTrainSelected = selectedTrainId === entry.trainId;
                return (
                  <div
                    key={entry.trainId}
                    className="mq-board-train-group"
                    data-train-selected={isTrainSelected}
                  >
                    <button
                      type="button"
                      className="mq-board-train-head"
                      onClick={() => {
                        onSelectTrain?.(entry.trainId);
                      }}
                    >
                      <span className="mq-board-train-head-left">
                        <GitMerge size={13} aria-hidden />
                        <span className="ui-sr-only">Inspect train </span>
                        <b>{entry.trainId}</b>
                        {train === undefined ? null : (
                          <span
                            className="mq-train-phase"
                            data-tone={trainStateTone(train.state)}
                          >
                            {train.state}
                          </span>
                        )}
                      </span>
                      <span>
                        {entry.batches.length} batch
                        {entry.batches.length === 1 ? "" : "es"}
                      </span>
                    </button>
                    {entry.batches.map((batch) => (
                      <Batch
                        key={batch.id}
                        batch={batch}
                        owner={owners?.get(batch.id)}
                        selected={batch.id === current.id}
                        trainHighlighted={isTrainSelected}
                        pulls={pulls}
                        onSelect={onSelect}
                        onDetails={onDetails}
                        navigate={(event) => {
                          move(event, rows, rows.indexOf(batch), onSelect);
                        }}
                      />
                    ))}
                  </div>
                );
              })}
            </section>
          );
        })}
      </div>
    </div>
  );
}
