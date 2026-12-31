import { Button, State } from "@shepherdjerred/console-ui";
import {
  CheckCircle2,
  CircleAlert,
  CircleX,
  Clock3,
  GitFork,
  GitMerge,
  LoaderCircle,
  Package,
  Workflow,
} from "lucide-react";
import { useState } from "react";
import { duration } from "#src/client/queue-model.ts";
import { historyRows, selectableMembers, timeAxis } from "./timeline-layout.ts";
import type { VisualProps } from "./visual-model.ts";
import "./timeline.css";

const operations = {
  wait: { name: "Merge wait", Icon: Clock3, success: "Unblocked" },
  checks: { name: "Checks", Icon: Workflow, success: "Passed" },
  main: { name: "Main checks", Icon: Workflow, success: "Passed" },
  merge: { name: "Merge", Icon: GitMerge, success: "On main" },
  publish: { name: "Publish", Icon: Package, success: "Published" },
};
const outcomes = {
  passed: { Icon: CheckCircle2, label: "Passed" },
  failed: { Icon: CircleX, label: "Failed" },
  running: { Icon: LoaderCircle, label: "Running" },
  waiting: { Icon: Clock3, label: "Waiting" },
  cancelled: { Icon: CircleX, label: "Cancelled" },
  superseded: { Icon: Clock3, label: "Superseded" },
  unknown: { Icon: CircleAlert, label: "Unconfirmed" },
};
type Interval = ReturnType<typeof timeAxis>["rows"][number];
type Member = ReturnType<typeof selectableMembers>[number];

function RunMembers({
  members,
  select,
  current,
}: {
  members: Member[];
  select: (member: Member) => void;
  current: Member | undefined;
}) {
  const [expanded, toggle] = useState(false);
  const visible = expanded ? members : members.slice(0, 3);
  if (!expanded && current !== undefined && !visible.includes(current))
    visible.splice(-1, 1, current);
  return (
    <div className="mq-time-prs">
      {visible.map((member) => (
        <button
          type="button"
          key={member.batchId + "-" + String(member.pr)}
          disabled={!member.available}
          aria-pressed={member === current}
          onClick={() => {
            select(member);
          }}
        >
          #{member.pr}
        </button>
      ))}
      {expanded || members.length > visible.length ? (
        <button
          type="button"
          aria-expanded={expanded}
          onClick={() => {
            toggle(!expanded);
          }}
        >
          {expanded ? "Less" : "+" + String(members.length - visible.length)}
        </button>
      ) : null}
    </div>
  );
}

const exact = new Intl.DateTimeFormat(undefined, {
  month: "short",
  day: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});
function describeInterval({ run, start, end, width }: Interval) {
  const stale = run.state === "passed" && run.previousBase;
  const operation = operations[run.kind];
  const { Icon: Result, label } = outcomes[run.state];
  const result = stale
    ? "Passed · old main"
    : run.state === "passed"
      ? operation.success
      : label;
  const split = run.kind === "checks" ? run.parentTrainId : null;
  const Icon = split === null ? operation.Icon : GitFork;
  const id = run.trainId ?? run.members[0]?.batchId;
  const mark = end === start;
  const timing = [
    run.observed ? "Observed by Hub" : "CI",
    exact.format(start),
    mark ? "" : "– " + exact.format(end),
  ].join(" ");
  const barLabel = width > 24 ? duration(end - start) : "";
  const tooltip = [
    barLabel,
    operation.name,
    id,
    "Attempt " + String(run.attempt),
    timing,
    result,
    run.reason,
  ]
    .filter(Boolean)
    .join(" · ");
  return {
    operation,
    Icon,
    id,
    split,
    tooltip,
    stale,
    mark,
    barLabel,
    Result,
    result,
  };
}

function RunRow({ view, interval }: { view: VisualProps; interval: Interval }) {
  const { run, start, end, left, width } = interval;
  const {
    operation,
    Icon,
    id,
    split,
    tooltip,
    stale,
    mark,
    barLabel,
    Result,
    result,
  } = describeInterval(interval);
  const members = selectableMembers(run, view.rows);
  const current = members.find(
    (member) => member.batchId === view.selected && member.pr === view.pr,
  );
  const choice = current ?? members.find((member) => member.available);
  const select = (member: Member) => {
    view.choose(member.batchId, member.pr, run.key);
  };
  const choose = () => {
    if (choice) select(choice);
  };
  return (
    <tr
      data-state={run.state}
      data-selected={current !== undefined}
      data-focus={view.runKey === run.key}
      title={tooltip}
    >
      <th scope="row">
        <div className="mq-time-name">
          <button type="button" onClick={choose} disabled={!choice}>
            <Icon size={14} aria-hidden />
            <span>
              <b>{operation.name}</b>
              <small>
                {id} · {run.attempt}
              </small>
              {split !== null && <small>Split from {split}</small>}
            </span>
          </button>
          <RunMembers members={members} select={select} current={current} />
        </div>
      </th>
      <td>
        <code title={run.baseSha ?? undefined}>
          {run.baseSha?.slice(0, 7) ?? "—"}
        </code>
      </td>
      <td>
        <button
          type="button"
          className="mq-time-track"
          disabled={!choice}
          onClick={choose}
          aria-label={tooltip}
        >
          <span
            className="mq-time-bar"
            data-stale={stale}
            data-point={mark}
            style={{ left: String(left) + "%", width: String(width) + "%" }}
          >
            {barLabel}
          </span>
        </button>
      </td>
      <td>
        <button
          type="button"
          className="mq-time-result"
          disabled={!choice}
          onClick={choose}
        >
          <Result size={14} aria-hidden />
          {result}
          <small>
            {mark
              ? "Point"
              : (run.observed ? "≈ " : "") + duration(end - start)}
          </small>
        </button>
      </td>
    </tr>
  );
}

function TickLabels({
  origin,
  span,
  ticks,
  elapsed,
}: ReturnType<typeof timeAxis> & { elapsed: boolean }) {
  const clock = new Intl.DateTimeFormat(
    undefined,
    span >= 86_400_000
      ? { month: "short", day: "numeric", hour: "numeric", hourCycle: "h23" }
      : {
          hour: "2-digit",
          minute: "2-digit",
          second: span < 300_000 ? "2-digit" : undefined,
          hourCycle: "h23",
        },
  );
  return (
    <div className="mq-time-axis">
      {ticks.map((at, i) => (
        <span
          key={at}
          style={{ left: String(i * 25) + "%" }}
          title={exact.format(at)}
        >
          {elapsed ? duration(at - origin) : clock.format(at)}
        </span>
      ))}
    </div>
  );
}

export function QueueTimeline(view: VisualProps) {
  const [elapsed, setElapsed] = useState(false);
  const [all, setAll] = useState(false);
  if (view.runs.length === 0)
    return <State kind="empty">No run history for the matching PRs.</State>;
  const preview = historyRows(view, false);
  const runs = all ? historyRows(view, true) : preview;
  const axis = timeAxis(runs, view.now);
  return (
    <section className="mq-time" aria-label="Run history">
      <div className="mq-time-tools">
        <h2>Run history</h2>
        <span>
          <i data-state="running" />
          Running
        </span>
        <span>
          <i data-state="passed" />
          Succeeded
        </span>
        <span>
          <i data-state="failed" />
          Failed
        </span>
        <span>
          <i data-state="passed" data-stale="true" />
          Passed on older main
        </span>
        {preview.length < view.runs.length && (
          <Button
            aria-expanded={all}
            onClick={() => {
              setAll(!all);
            }}
          >
            {all
              ? "Focus on selection"
              : "Show all " + String(view.runs.length) + " runs"}
          </Button>
        )}
        <div className="mq-switch" role="group" aria-label="Timeline scale">
          <button
            type="button"
            aria-pressed={!elapsed}
            onClick={() => {
              setElapsed(false);
            }}
          >
            Clock
          </button>
          <button
            type="button"
            aria-pressed={elapsed}
            onClick={() => {
              setElapsed(true);
            }}
          >
            Elapsed
          </button>
        </div>
      </div>
      <div
        className="mq-time-scroll"
        role="region"
        aria-label="Runs by time"
        tabIndex={0}
      >
        <table>
          <thead>
            <tr>
              <th scope="col">Run and pull requests</th>
              <th scope="col">Revision</th>
              <th scope="col" aria-label="Run interval">
                <TickLabels {...axis} elapsed={elapsed} />
              </th>
              <th scope="col">Result</th>
            </tr>
          </thead>
          <tbody>
            {axis.rows.map((interval) => (
              <RunRow key={interval.run.key} interval={interval} view={view} />
            ))}
          </tbody>
        </table>
      </div>
      <p>
        Select a run to inspect it or a PR to trace its history. ≈ indicates Hub
        observation times. Points mark individual events.{" "}
        {elapsed
          ? "Elapsed from " + exact.format(axis.origin) + "."
          : exact.format(axis.origin) +
            " – " +
            exact.format(axis.origin + axis.span) +
            "."}
      </p>
    </section>
  );
}
