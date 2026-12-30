import {
  ButtonLink,
  Chip,
  CopyButton,
  RelativeTime,
} from "@shepherdjerred/console-ui";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import type { MergeTrainStatus } from "@shepherdjerred/ops-model/merge-train.ts";
import {
  githubCommitLink,
  githubPullRequestLink,
} from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ArrowUpRight,
  CircleAlert,
  CircleCheck,
  Clock3,
  GitBranch,
  GitCommitHorizontal,
  GitPullRequest,
  CircleX,
  Layers,
  ShieldAlert,
  Terminal,
  Workflow,
} from "lucide-react";
import { BatchOwnerChip } from "./flow.tsx";
import {
  group,
  statusText,
  type BatchOwnerInfo,
  type Pulls,
} from "./queue-model.ts";
import { AttemptTimes } from "./times.tsx";
import "./inspector.css";

type Detail = { batch: MergeStatus; pulls: Pulls };
function EvidenceLinks({
  batch,
  owner,
}: {
  batch: MergeStatus;
  owner: BatchOwnerInfo | undefined;
}) {
  const proof = batch.mainPipeline;
  return (
    <div className="mq-inline-links">
      {proof?.url === undefined ? null : (
        <ButtonLink
          variant={group(batch) === "attention" ? "primary" : "default"}
          href={proof.url}
          target="_blank"
          rel="noreferrer"
        >
          Main CI for {batch.id} <ArrowUpRight size={14} aria-hidden />
        </ButtonLink>
      )}
      {batch.pipelineUrl === undefined ? null : (
        <ButtonLink
          variant={batch.state === "needs-action" ? "primary" : "default"}
          href={batch.pipelineUrl}
          target="_blank"
          rel="noreferrer"
        >
          View CI run <ArrowUpRight size={14} aria-hidden />
        </ButtonLink>
      )}
      {proof?.urls
        .filter((url) => url !== proof.url)
        .map((url, index) => (
          <Chip key={url} href={url} external>
            Main run {index + 1} for {batch.id}
          </Chip>
        ))}
      {batch.state === "needs-action" && batch.affectedPr !== undefined ? (
        <Chip href={githubPullRequestLink(batch.affectedPr).url} external>
          Open PR #{batch.affectedPr}
        </Chip>
      ) : null}
      {batch.incidentId === undefined ? null : (
        <Chip href={"/incidents/" + batch.incidentId}>{batch.incidentId}</Chip>
      )}
      <BatchOwnerChip batch={batch} owner={owner} linkToAgent />
    </div>
  );
}

function Recovery({ batch, stale }: { batch: MergeStatus; stale: boolean }) {
  if (
    stale ||
    batch.terminal ||
    batch.state !== "needs-action" ||
    batch.producer !== undefined ||
    batch.incidentId !== undefined
  )
    return null;
  const retry = "toolkit merge retry " + batch.id;
  const attempt = "--expected-attempt " + String(batch.attempt);
  const command = retry + " " + attempt;
  return (
    <div className="mq-inline-command">
      <Terminal size={15} aria-hidden />
      <code>
        {retry} <span>{attempt}</span>
      </code>
      <CopyButton key={command} text={command} label="Copy retry command" />
    </div>
  );
}

export function batchCliCommand(batch: MergeStatus): {
  readonly command: string;
  readonly label: string;
} {
  if (!batch.terminal && batch.state !== "needs-action") {
    return {
      command: "toolkit merge wait " + batch.id,
      label: "Copy wait command",
    };
  }
  return {
    command: "toolkit merge status " + batch.id,
    label: "Copy status command",
  };
}

function BatchCommand({ batch }: { batch: MergeStatus }) {
  const { command, label } = batchCliCommand(batch);
  return (
    <div className="mq-inline-command">
      <Terminal size={15} aria-hidden />
      <code>{command}</code>
      <CopyButton key={command} text={command} label={label} />
    </div>
  );
}

function evidenceHeading(
  batch: MergeStatus,
  train: MergeTrainStatus | undefined,
) {
  if (batch.state === "unknown") return "Main is paused";
  if (batch.mainPipeline !== undefined)
    return "Main CI · " + batch.mainPipeline.status;
  if (batch.state === "needs-action" && batch.affectedPr !== undefined)
    return "Check PR #" + String(batch.affectedPr);
  return statusText(batch, train);
}

function Evidence({
  batch,
  train,
  owner,
  stale,
}: {
  batch: MergeStatus;
  train: MergeTrainStatus | undefined;
  owner: BatchOwnerInfo | undefined;
  stale: boolean;
}) {
  const proof = batch.mainPipeline;
  const problem = batch.state === "unknown";
  const Glyph = problem
    ? ShieldAlert
    : group(batch) === "attention"
      ? CircleAlert
      : batch.state === "merged"
        ? CircleCheck
        : Workflow;
  return (
    <section className="mq-inline-evidence">
      <h3 className="mq-line">
        <Glyph size={17} aria-hidden />
        {evidenceHeading(batch, train)}
      </h3>
      {problem ? (
        <p>Further merges are paused until GitHub confirms the outcome.</p>
      ) : null}
      {batch.reason !== null && batch.reason !== proof?.reason ? (
        <p>{batch.reason}</p>
      ) : null}
      {proof ? <p>{proof.reason}</p> : null}
      {proof && proof.duplicateCount > 0 ? (
        <p>
          {proof.duplicateCount} duplicate{" "}
          {proof.duplicateCount === 1 ? "run" : "runs"}
        </p>
      ) : null}
      <Recovery batch={batch} stale={stale} />
      <BatchCommand batch={batch} />
      <EvidenceLinks batch={batch} owner={owner} />
      <div className="mq-inline-updated">
        <Clock3 size={13} aria-hidden />
        Updated <RelativeTime value={batch.updatedAt} />
        {batch.producer ? <span>{batch.producer}</span> : null}
      </div>
    </section>
  );
}

function Members({ batch, pulls }: Detail) {
  const stack = batch.members.length > 1;
  const number = batch.prepared?.stackNumber;
  return (
    <section className="mq-inline-members">
      <div className="mq-inline-head">
        <h3 className="mq-line">
          <Layers size={15} aria-hidden />
          {stack ? "Stack order" : "Pull request"}
          {number == null ? null : " #" + String(number)}
        </h3>
        <span className="mq-line">
          <GitBranch size={13} aria-hidden />
          main
        </span>
        {batch.prepared ? (
          <Chip href={githubCommitLink(batch.prepared.baseSha).url} external>
            Base {batch.prepared.baseSha.slice(0, 7)}
          </Chip>
        ) : null}
      </div>
      <ol
        className="mq-inline-order"
        role="list"
        aria-label={
          stack ? "Pull requests from base to tip" : "Submitted pull request"
        }
      >
        {batch.members.map(({ pr, headSha }, index) => {
          const metadata = pulls.get(pr);
          const commit = batch.commits[index];
          const affected =
            batch.state === "needs-action" && batch.affectedPr === pr;
          const Glyph = affected
            ? CircleX
            : stack
              ? GitCommitHorizontal
              : GitPullRequest;
          return (
            <li className="mq-inline-pr" data-affected={affected} key={pr}>
              <Glyph size={17} aria-hidden />
              <div className="mq-inline-content">
                <a
                  className="mq-inline-title"
                  href={githubPullRequestLink(pr).url}
                  target="_blank"
                  rel="noreferrer"
                >
                  <b>#{pr}</b> {metadata?.title ?? "View pull request"}
                </a>
                <div className="mq-inline-meta">
                  {metadata?.branch === undefined ? null : (
                    <code>{metadata.branch}</code>
                  )}
                  {metadata ? <span>@{metadata.authorLogin}</span> : null}
                  {affected ? <strong>Needs action</strong> : null}
                  {commit === undefined ? null : (
                    <Chip href={githubCommitLink(commit).url} external>
                      Landed {commit.slice(0, 7)}
                    </Chip>
                  )}
                </div>
              </div>
              <a
                className="mq-inline-revision"
                href={githubCommitLink(headSha).url}
                target="_blank"
                rel="noreferrer"
                title={headSha}
              >
                {headSha.slice(0, 7)} <ArrowUpRight size={12} aria-hidden />
                <span className="ui-sr-only"> submitted head for PR #{pr}</span>
              </a>
            </li>
          );
        })}
      </ol>
    </section>
  );
}

export function Inspector({
  batch,
  train,
  pulls,
  owner,
  scope,
  stale,
}: Detail & {
  train?: MergeTrainStatus | undefined;
  owner?: BatchOwnerInfo | undefined;
  scope: string;
  stale: boolean;
}) {
  return (
    <section className="mq-inline" aria-label={batch.id + " details"}>
      <h2 className="ui-sr-only">{batch.id} details</h2>
      <div className="mq-inline-body">
        <Evidence batch={batch} train={train} owner={owner} stale={stale} />
        <Members batch={batch} pulls={pulls} />
      </div>
      <AttemptTimes batch={batch} scope={scope} />
    </section>
  );
}
