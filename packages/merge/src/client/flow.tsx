import { Chip } from "@shepherdjerred/console-ui";
import type {
  MergeMember,
  MergeStatus,
} from "@shepherdjerred/ops-model/merge.ts";
import { githubCommitLink } from "@shepherdjerred/ops-model/tool-links.ts";
import {
  ArrowUpRight,
  Check,
  CircleAlert,
  CircleDashed,
  CircleX,
  GitMerge,
  GitPullRequest,
  Layers,
  Package,
  Workflow,
  type LucideIcon,
} from "lucide-react";
import {
  ownerChipSeverity,
  phaseStatus,
  statusText,
  type BatchOwnerInfo,
} from "./queue-model.ts";

export const modeLabel = {
  atomic: "Atomic stack",
  single: "Single PR",
  automatic: "Automatic stack",
};

/** Preserve the ordered position of an affected PR, even deep in a long stack. */
export function previewMembers(batch: MergeStatus): (MergeMember | number)[] {
  const { members, affectedPr } = batch;
  if (members.length <= 3) return members;
  const index = members.findIndex(({ pr }) => pr === affectedPr);
  const affected = members[index];
  if (affected !== undefined && index > 0 && index < members.length - 1)
    return [index, affected, members.length - index - 1];
  return [...members.slice(0, 1), members.length - 2, ...members.slice(-1)];
}

type Phase = ReturnType<typeof phaseStatus>;
type NodeProps = {
  label: string;
  step: Phase;
  detail: string;
  icon: LucideIcon;
  url?: string | undefined;
};
const descriptions = {
  done: "Passed",
  active: "In progress",
  attention: "Needs action",
  pending: "Pending",
  cancelled: "Cancelled",
};

function Stage({ label, step, detail, icon, url }: NodeProps) {
  const Glyph = {
    done: Check,
    active: icon,
    attention: CircleAlert,
    pending: icon,
    cancelled: CircleX,
  }[step];
  return (
    <li
      className="mq-flow-stage"
      data-phase={step}
      aria-current={step === "active" ? "step" : undefined}
    >
      <span>{label}</span>
      <span className="mq-flow-dot">
        <Glyph size={17} aria-hidden />
      </span>
      {url === undefined ? (
        <small>{detail}</small>
      ) : (
        <a href={url} target="_blank" rel="noreferrer">
          {detail}
          <ArrowUpRight size={13} aria-hidden />
        </a>
      )}
    </li>
  );
}

function mergeDetail(batch: MergeStatus, step: Phase) {
  if (step === "done") return "Merged";
  if (batch.state === "reconciling") return "Awaiting GitHub";
  if (step === "active" || step === "attention") return statusText(batch);
  return descriptions[step];
}

function Stages({ batch }: { batch: MergeStatus }) {
  const checks = phaseStatus(batch, "checks");
  const merge = phaseStatus(batch, "merge");
  const main = phaseStatus(batch, "main");
  const proof = batch.mainPipeline;
  const registered = main === "done";
  const registration = registered
    ? "done"
    : main === "cancelled"
      ? "cancelled"
      : "pending";
  return (
    <ol className="mq-flow-stages" aria-label="Merge stages">
      <Stage
        label={batch.members.length === 1 ? "PR checks" : "Stack checks"}
        icon={Workflow}
        step={checks}
        detail={batch.state === "queued" ? "Queued" : descriptions[checks]}
        url={batch.pipelineUrl}
      />
      <Stage
        label={batch.state === "reconciling" ? "Verifying merge" : "Merge"}
        icon={GitMerge}
        step={merge}
        detail={mergeDetail(batch, merge)}
      />
      <Stage
        label="Main CI"
        icon={Workflow}
        step={main}
        detail={
          main === "attention"
            ? (proof?.status ?? "Unconfirmed")
            : descriptions[main]
        }
        url={proof?.url}
      />
      <Stage
        label="Delivery"
        icon={Package}
        step={registration}
        detail={
          registered
            ? "Registered"
            : main === "attention"
              ? "Unconfirmed"
              : descriptions[registration]
        }
      />
    </ol>
  );
}

function Inputs({ batch }: { batch: MergeStatus }) {
  const members = previewMembers(batch);
  const checks = phaseStatus(batch, "checks");
  const mark = checks === "done" ? Check : CircleDashed;
  return (
    <div className="mq-flow-inputs" data-phase={checks}>
      <svg
        className="mq-flow-wires"
        aria-hidden="true"
        viewBox="0 0 100 152"
        preserveAspectRatio="none"
        fill="none"
      >
        {members.map((member, index) => {
          const y = 76 + 43 * (index - (members.length - 1) / 2);
          return (
            <path
              key={
                typeof member === "number" ? "gap-" + String(index) : member.pr
              }
              d={`M0 ${String(y)} H20 C55 ${String(y)} 52 76 88 76 H100`}
              stroke="currentColor"
              strokeWidth="1.6"
              vectorEffect="non-scaling-stroke"
            />
          );
        })}
      </svg>
      {members.map((member, index) => {
        if (typeof member === "number")
          return (
            <div className="mq-flow-source" key={"gap-" + String(index)}>
              <Layers size={14} aria-hidden /> {member} more
            </div>
          );
        const problem = batch.needsAction && batch.affectedPr === member.pr;
        const Mark = problem ? CircleAlert : mark;
        return (
          <div
            className="mq-flow-source"
            data-problem={problem}
            key={member.pr}
          >
            <GitPullRequest size={14} aria-hidden />
            <b>#{member.pr}</b>
            <code title={member.headSha}>{member.headSha.slice(0, 7)}</code>
            <Mark size={15} aria-hidden />
          </div>
        );
      })}
    </div>
  );
}

export function BatchOwnerChip({
  batch,
  owner,
  linkToAgent = false,
}: {
  readonly batch: MergeStatus;
  readonly owner: BatchOwnerInfo | undefined;
  readonly linkToAgent?: boolean | undefined;
}): React.JSX.Element | null {
  if (owner === undefined || batch.terminal) return null;
  const severity = ownerChipSeverity(owner.kind, batch.needsAction);
  const href =
    linkToAgent && owner.agentKey !== undefined
      ? `/agents/${encodeURIComponent(owner.agentKey)}`
      : undefined;
  return (
    <Chip
      severity={severity}
      {...(href === undefined ? {} : { href })}
      {...(owner.detail === undefined ? {} : { title: owner.detail })}
    >
      {owner.label}
    </Chip>
  );
}

export function MergeFlow({ batch }: { batch: MergeStatus }) {
  const active = batch.state === "dispatching" || batch.state === "reconciling";
  const base = batch.prepared?.baseSha;
  return (
    <section
      className="mq-flow"
      id="mq-board-flow"
      tabIndex={-1}
      aria-label={"Merge progress for " + batch.id}
    >
      <div className="mq-flow-info">
        <h2>{active ? "In progress" : "Selected batch"}</h2>
        <b>{batch.id}</b>
        <span>
          <Layers size={14} aria-hidden />
          {modeLabel[batch.mode]}
          {batch.members.length > 1
            ? " · " + String(batch.members.length) + " PRs"
            : null}
        </span>
        {base === undefined ? null : (
          <a href={githubCommitLink(base).url} target="_blank" rel="noreferrer">
            Base <code>{base.slice(0, 7)}</code>
            <ArrowUpRight size={13} aria-hidden />
          </a>
        )}
      </div>
      <div className="mq-flow-graph">
        <Inputs batch={batch} />
        <Stages batch={batch} />
      </div>
    </section>
  );
}
