import { Button, ButtonLink, Chip } from "@shepherdjerred/console-ui";
import type {
  MergeTrainMember,
  MergeTrainStatus,
} from "@shepherdjerred/ops-model/merge-train.ts";
import {
  githubCommitLink,
  githubPullRequestLink,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ArrowUpRight,
  Filter,
  GitMerge,
  GitPullRequest,
  Layers,
  Split,
  X,
} from "lucide-react";
import {
  memberStatusLabels,
  memberStatusTone,
  pipelineNumberFromUrl,
  timestamp,
  trainStateTone,
  type Pulls,
} from "./queue-model.ts";
import "./train-detail.css";

function TrainMemberRow({
  member,
  pulls,
  onSelectBatch,
}: {
  member: MergeTrainMember;
  pulls: Pulls;
  onSelectBatch: (batchId: string) => void;
}) {
  const tone = memberStatusTone(member.status);
  return (
    <li className="mq-train-member" data-tone={tone}>
      <div className="mq-train-member-head">
        <button
          type="button"
          className="mq-train-member-batch"
          onClick={() => {
            onSelectBatch(member.batchId);
          }}
        >
          <Layers size={13} aria-hidden />
          {member.batchId}
        </button>
        <span className="mq-train-links">
          {member.expectedTreeSha === null ? null : (
            <code
              className="mq-train-member-sha"
              title={member.expectedTreeSha}
            >
              tree {member.expectedTreeSha.slice(0, 7)}
            </code>
          )}
          <span className="mq-train-phase" data-tone={tone}>
            {memberStatusLabels[member.status]}
          </span>
        </span>
      </div>
      <ul
        className="mq-train-member-prs"
        role="list"
        aria-label={"Pull requests in " + member.batchId}
      >
        {member.members.map(({ pr, headSha }, index) => {
          const title = pulls.get(pr)?.title;
          const landedCommit = member.landedCommits[index];
          return (
            <li key={pr}>
              <GitPullRequest size={13} aria-hidden />
              <a
                href={githubPullRequestLink(pr).url}
                target="_blank"
                rel="noreferrer"
              >
                #{pr}
                {title === undefined ? "" : " " + title}
                <ArrowUpRight size={11} aria-hidden />
              </a>
              <code title={headSha}>{headSha.slice(0, 7)}</code>
              {landedCommit === undefined ? null : (
                <Chip href={githubCommitLink(landedCommit).url} external>
                  Landed {landedCommit.slice(0, 7)}
                </Chip>
              )}
            </li>
          );
        })}
      </ul>
      {member.reason === undefined ? null : (
        <p className="mq-train-member-reason">{member.reason}</p>
      )}
    </li>
  );
}

export function TrainDetail({
  train,
  trainsById,
  childTrains,
  filtered,
  pulls,
  onSelectTrain,
  onToggleFilterTrain,
  onSelectBatch,
}: {
  train: MergeTrainStatus;
  trainsById: ReadonlyMap<string, MergeTrainStatus>;
  childTrains: readonly MergeTrainStatus[];
  filtered: boolean;
  pulls: Pulls;
  onSelectTrain: (id: string | null) => void;
  onToggleFilterTrain: (id: string) => void;
  onSelectBatch: (batchId: string) => void;
}) {
  const tone = trainStateTone(train.state);
  const parentTrain =
    train.parentTrainId === null
      ? undefined
      : trainsById.get(train.parentTrainId);

  return (
    <section
      id="mq-train-detail"
      className="mq-train-detail"
      aria-label={train.id + " train details"}
    >
      <div className="mq-train-detail-head">
        <div className="mq-train-detail-id">
          <GitMerge size={16} aria-hidden />
          <h3>{train.id}</h3>
          <span className="mq-train-phase" data-tone={tone}>
            {train.state}
          </span>
          <code>Attempt {train.attempt}</code>
          {train.branchName === null ? null : <code>{train.branchName}</code>}
        </div>
        <div className="mq-train-detail-actions">
          <Button
            aria-pressed={filtered}
            onClick={() => {
              onToggleFilterTrain(train.id);
            }}
          >
            <Filter size={13} aria-hidden />
            {filtered ? "Showing " + train.id : "Filter queue to " + train.id}
          </Button>
          <Button
            aria-label={"Close " + train.id + " details"}
            onClick={() => {
              onSelectTrain(null);
            }}
          >
            <X size={13} aria-hidden />
            Close
          </Button>
        </div>
      </div>

      {train.reason === null ? null : (
        <p className="mq-train-detail-reason">{train.reason}</p>
      )}

      <div className="mq-train-detail-meta">
        <Chip href={githubCommitLink(train.baseSha).url} external>
          Base {train.baseSha.slice(0, 7)}
        </Chip>
        {train.trainSha === null ? null : (
          <Chip href={githubCommitLink(train.trainSha).url} external>
            Tip {train.trainSha.slice(0, 7)}
          </Chip>
        )}
        {train.parentTrainId === null ? null : parentTrain === undefined ? (
          <span className="mq-train-bisect">
            <Split size={12} aria-hidden /> Bisect of {train.parentTrainId}
          </span>
        ) : (
          <button
            type="button"
            className="mq-train-lineage-btn"
            onClick={() => {
              onSelectTrain(parentTrain.id);
            }}
          >
            <Split size={12} aria-hidden />
            Parent: {parentTrain.id}
          </button>
        )}
        {childTrains.map((child) => (
          <button
            key={child.id}
            type="button"
            className="mq-train-lineage-btn"
            onClick={() => {
              onSelectTrain(child.id);
            }}
          >
            <Split size={12} aria-hidden />
            Child: {child.id} ({child.state})
          </button>
        ))}
        {train.pipelineUrl === undefined ? null : (
          <ButtonLink href={train.pipelineUrl} target="_blank" rel="noreferrer">
            Train CI
            {pipelineNumberFromUrl(train.pipelineUrl) === undefined
              ? ""
              : " #" + String(pipelineNumberFromUrl(train.pipelineUrl))}
            <ArrowUpRight size={13} aria-hidden />
          </ButtonLink>
        )}
        {train.mainPipeline?.url === undefined ? null : (
          <ButtonLink
            href={train.mainPipeline.url}
            target="_blank"
            rel="noreferrer"
          >
            Main CI
            {train.mainPipeline.id === undefined
              ? ""
              : " #" + String(train.mainPipeline.id)}
            <ArrowUpRight size={13} aria-hidden />
          </ButtonLink>
        )}
        <time dateTime={train.updatedAt}>
          Updated {timestamp(train.updatedAt)}
        </time>
      </div>

      <ol
        className="mq-train-members"
        role="list"
        aria-label={"Member batches in " + train.id}
      >
        {train.members.map((member) => (
          <TrainMemberRow
            key={member.batchId}
            member={member}
            pulls={pulls}
            onSelectBatch={onSelectBatch}
          />
        ))}
      </ol>
    </section>
  );
}
