import { Button } from "@shepherdjerred/console-ui";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import { githubCommitLink } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ArrowUpRight,
  Filter,
  GitBranch,
  GitMerge,
  Layers,
  Split,
  SquareTerminal,
} from "lucide-react";
import {
  pipelineNumberFromUrl,
  trainChildrenByParent,
  trainMemberStats,
  trainStateTone,
  type Pulls,
} from "./queue-model.ts";
import { TrainDetail } from "./train-detail.tsx";
import "./trains.css";

type TrainsStripProps = {
  trains: readonly MergeTrainStatus[];
  selectedTrainId: string | null;
  filterTrainId: string | null;
  pulls: Pulls;
  onSelectTrain: (id: string | null) => void;
  onToggleFilterTrain: (id: string) => void;
  onSelectBatch: (batchId: string) => void;
};

function TrainCiLinks({ train }: { train: MergeTrainStatus }) {
  const trainUrl = train.pipelineUrl;
  const mainUrl = train.mainPipeline?.url;
  const trainNum = pipelineNumberFromUrl(trainUrl);
  const mainNum =
    train.mainPipeline?.id === undefined
      ? pipelineNumberFromUrl(mainUrl)
      : String(train.mainPipeline.id);
  const showMain = mainUrl !== undefined && mainUrl !== trainUrl;

  if (trainUrl === undefined && !showMain) return null;
  return (
    <span className="mq-train-links">
      {trainUrl === undefined ? null : (
        <a href={trainUrl} target="_blank" rel="noreferrer">
          <SquareTerminal size={12} aria-hidden />
          Train CI{trainNum === undefined ? "" : " #" + trainNum}
          <ArrowUpRight size={11} aria-hidden />
          <span className="ui-sr-only"> for {train.id}</span>
        </a>
      )}
      {showMain ? (
        <a href={mainUrl} target="_blank" rel="noreferrer">
          <SquareTerminal size={12} aria-hidden />
          Main CI{mainNum === undefined ? "" : " #" + mainNum}
          <ArrowUpRight size={11} aria-hidden />
          <span className="ui-sr-only"> for {train.id}</span>
        </a>
      ) : null}
    </span>
  );
}

export function MergeTrainsStrip({
  trains,
  selectedTrainId,
  filterTrainId,
  pulls,
  onSelectTrain,
  onToggleFilterTrain,
  onSelectBatch,
}: TrainsStripProps) {
  if (trains.length === 0) return null;
  const visible = trains.slice(0, 6);
  const activeCount = trains.filter((train) => !train.terminal).length;
  const trainsById = new Map(trains.map((train) => [train.id, train]));
  const childrenByParent = trainChildrenByParent(trains);
  const selectedTrain =
    selectedTrainId === null ? undefined : trainsById.get(selectedTrainId);

  return (
    <section className="mq-trains" aria-label="Merge trains">
      <div className="mq-trains-head">
        <div className="mq-trains-title">
          <Layers size={15} aria-hidden />
          <h2>Merge trains</h2>
          {activeCount > 0 ? (
            <span className="mq-trains-count" data-tone="active">
              {activeCount} active
            </span>
          ) : null}
          <span className="mq-trains-count">{trains.length} tracked</span>
        </div>
        {filterTrainId === null ? null : (
          <div className="mq-trains-filter-pill">
            <Filter size={12} aria-hidden />
            <span>Filtered to {filterTrainId}</span>
            <Button
              onClick={() => {
                onToggleFilterTrain(filterTrainId);
              }}
            >
              Show all
            </Button>
          </div>
        )}
      </div>

      <ul className="mq-trains-list" role="list">
        {visible.map((train) => {
          const tone = trainStateTone(train.state);
          const stats = trainMemberStats(train);
          const children = childrenByParent.get(train.id) ?? [];
          const isSelected = selectedTrainId === train.id;
          return (
            <li key={train.id}>
              <article
                className="mq-train-card"
                data-tone={tone}
                data-selected={isSelected}
              >
                <div className="mq-train-top">
                  <h3 className="mq-train-heading">
                    <button
                      type="button"
                      className="mq-train-select"
                      aria-label={"Select " + train.id}
                      aria-pressed={isSelected}
                      aria-controls={isSelected ? "mq-train-detail" : undefined}
                      onClick={() => {
                        onSelectTrain(isSelected ? null : train.id);
                      }}
                    >
                      <GitMerge size={14} aria-hidden />
                      {train.id}
                    </button>
                    <span className="mq-train-phase" data-tone={tone}>
                      {train.state}
                    </span>
                  </h3>
                  {train.parentTrainId === null ? null : (
                    <span className="mq-train-bisect">
                      <Split size={12} aria-hidden /> Bisect from{" "}
                      {train.parentTrainId}
                    </span>
                  )}
                  {children.length === 0 ? null : (
                    <span className="mq-train-bisect">
                      <Split size={12} aria-hidden /> →{" "}
                      {children.map((child) => child.id).join(", ")}
                    </span>
                  )}
                </div>

                <div className="mq-train-prs-row">
                  <div className="mq-train-prs" title={stats.prsSummary}>
                    {stats.includedBatches} batch
                    {stats.includedBatches === 1 ? "" : "es"}:{" "}
                    {stats.prsSummary}
                  </div>
                  <span className="mq-train-pr-count">
                    {stats.prCount} PR{stats.prCount === 1 ? "" : "s"}
                    {stats.evictedBatches > 0
                      ? ` · ${String(stats.evictedBatches)} evicted`
                      : ""}
                  </span>
                </div>

                <div className="mq-train-foot">
                  <a
                    className="mq-train-base"
                    href={githubCommitLink(train.baseSha).url}
                    target="_blank"
                    rel="noreferrer"
                    title={train.baseSha}
                  >
                    <GitBranch size={12} aria-hidden />
                    <code>{train.baseSha.slice(0, 7)}</code>
                    <span className="ui-sr-only">
                      {" "}
                      base commit for {train.id}
                    </span>
                  </a>
                  <TrainCiLinks train={train} />
                </div>
              </article>
            </li>
          );
        })}
      </ul>

      {selectedTrain === undefined ? null : (
        <TrainDetail
          train={selectedTrain}
          trainsById={trainsById}
          childTrains={childrenByParent.get(selectedTrain.id) ?? []}
          filtered={filterTrainId === selectedTrain.id}
          pulls={pulls}
          onSelectTrain={onSelectTrain}
          onToggleFilterTrain={onToggleFilterTrain}
          onSelectBatch={onSelectBatch}
        />
      )}
    </section>
  );
}
