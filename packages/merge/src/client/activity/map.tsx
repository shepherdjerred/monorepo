import { Button } from "@shepherdjerred/console-ui";
import type { MergeStatus } from "@shepherdjerred/ops-model/merge.ts";
import {
  Check,
  ChevronLeft,
  ChevronRight,
  CircleAlert,
  Clock3,
  Cloud,
  GitFork,
  GitMerge,
  GitPullRequest,
  Layers,
  LockKeyhole,
  Package,
  Workflow,
} from "lucide-react";
import { useState } from "react";
import {
  checkPhase,
  checkDetails,
  gateStatus,
  afterMerge,
  mapLayout,
  type MapLane,
  type MapEntry,
} from "./map-layout.ts";
import {
  phaseStatus,
  primaryPull,
  pipelineNumberFromUrl,
} from "#src/client/queue-model.ts";
import type { VisualProps } from "./visual-model.ts";
import "./map.css";

function Request({ entry, view }: { entry: MapEntry; view: VisualProps }) {
  const { batch, pr, position } = entry;
  const pull = view.pulls.get(pr);
  const owner = view.owners.get(batch.id);
  const name =
    owner?.byPr?.get(pr)?.label ??
    owner?.label ??
    pull?.authorLogin ??
    batch.id;
  return (
    <button
      type="button"
      className="mq-map-request"
      onClick={() => {
        view.choose(batch.id, pr);
      }}
      aria-pressed={batch.id === view.selected && pr === view.pr}
    >
      <GitPullRequest size={15} aria-hidden />
      <span>
        <b title={pull?.title}>{pull?.title ?? "PR #" + String(pr)}</b>
        <small title={name}>
          #{pr} · {name}
        </small>
      </span>
      {batch.members.length > 1 && (
        <small title="Position in stack">
          <Layers size={12} aria-hidden />
          {position}/{batch.members.length}
        </small>
      )}
    </button>
  );
}

const checks = {
  pending: { label: "Waiting for checks", Icon: Clock3, tone: "unknown" },
  active: { label: "Checking changes", Icon: Workflow, tone: "info" },
  done: { label: "Checks passed", Icon: Check, tone: "ok" },
  attention: { label: "Needs a fix", Icon: CircleAlert, tone: "error" },
  cancelled: { label: "Cancelled", Icon: Clock3, tone: "unknown" },
};

function CheckGroup({
  lane,
  view,
  batch,
}: {
  lane: MapLane;
  view: VisualProps;
  batch: MergeStatus;
}) {
  const {
    train,
    attempt,
    current,
    origin,
    phase: status,
    base,
    pipeline,
  } = checkDetails(view, batch);
  const phase = checks[status];
  const { Icon } = phase;
  const count = lane.entries.length;
  const total = Math.max(
    count,
    train?.members.reduce(
      (sum, m) =>
        m.status === "included" || m.status === "landed"
          ? sum + m.members.length
          : sum,
      0,
    ) ?? count,
  );
  const number = pipelineNumberFromUrl(pipeline);
  const selected = lane.current !== undefined;
  return (
    <div className="mq-map-check-wrap">
      <button
        type="button"
        className="mq-map-check"
        data-sev={phase.tone}
        aria-pressed={selected}
        onClick={() => {
          view.choose(
            batch.id,
            lane.current?.pr ?? primaryPull(batch),
            current?.key,
          );
        }}
      >
        <b>
          <Icon size={15} aria-hidden />
          {total === 1
            ? "#" + String(lane.entries[0]?.pr) + " alone"
            : String(total) + " PRs together"}
          {total !== count && " · " + String(count) + " shown"}
        </b>
        <span>
          {phase.label}
          {attempt > 1 && " · attempt " + String(attempt)}
        </span>
        <small>
          {current?.trainId ?? lane.id}
          {base !== undefined && base !== null && " · main " + base.slice(0, 7)}
        </small>
        {origin !== null && origin !== undefined && (
          <small>
            <GitFork size={13} aria-hidden />
            Split from {origin}
          </small>
        )}
      </button>
      {pipeline !== undefined && (
        <a href={pipeline} target="_blank" rel="noreferrer">
          CI {number === undefined ? "run" : "#" + number} ↗
        </a>
      )}
    </div>
  );
}

function Lane({
  lane,
  view,
  toggle,
}: {
  lane: MapLane;
  view: VisualProps;
  toggle: () => void;
}) {
  const batch = lane.current?.batch ?? lane.entries[0]?.batch;
  if (batch === undefined) return null;
  const height = lane.size;
  const first =
    (height - lane.visible.length * 52 - (lane.overflow ? 36 : 0)) / 2 + 26;
  return (
    <div
      className="mq-map-lane"
      data-related={lane.current !== undefined}
      style={{ height }}
    >
      <svg
        className="mq-map-wires"
        viewBox={"0 0 1000 " + String(height)}
        aria-hidden
        preserveAspectRatio="none"
      >
        {lane.visible.map((entry, index) => {
          const y = String(first + index * 52),
            to = String(height / 2);
          return (
            <path
              key={entry.batch.id + "-" + String(entry.pr)}
              data-current={lane.current === entry}
              d={`M265 ${y} C310 ${y} 310 ${to} 365 ${to}`}
            />
          );
        })}
      </svg>
      <div className="mq-map-inputs">
        {lane.visible.map((entry) => (
          <Request
            key={entry.batch.id + "-" + String(entry.pr)}
            entry={entry}
            view={view}
          />
        ))}
        {lane.overflow && (
          <button
            type="button"
            className="mq-map-expand"
            aria-expanded={lane.open}
            onClick={toggle}
          >
            {lane.open
              ? "Collapse group"
              : "Show all " + String(lane.entries.length) + " PRs"}
          </button>
        )}
      </div>
      <CheckGroup lane={lane} view={view} batch={batch} />
    </div>
  );
}

function Gate({
  batch,
  view,
  evidence,
}: {
  batch: MergeStatus;
  view: VisualProps;
  evidence: ReturnType<typeof afterMerge>;
}) {
  const { label, detail } = gateStatus(view, batch);
  const merged = label === "On main";
  const Icon = merged ? Check : label === "On hold" ? LockKeyhole : GitMerge;
  return (
    <>
      <div
        className="mq-map-gate"
        data-merged={merged}
        data-held={label === "On hold"}
      >
        <b>{label}</b>
        <span>
          <Icon size={18} aria-hidden />
        </span>
        <small>{detail}</small>
      </div>
      <div className="mq-map-after">
        <div data-sev={evidence.tone}>
          <Workflow size={15} aria-hidden />
          <span>
            <b>{evidence.heading}</b>
            <small title={evidence.checks}>{evidence.checks}</small>
          </span>
        </div>
        <div data-sev={evidence.publish === "Published" ? "ok" : "unknown"}>
          <Package size={15} aria-hidden />
          <span>
            <b>Publication</b>
            <small>{evidence.publish}</small>
          </span>
        </div>
        <div>
          <Cloud size={15} aria-hidden />
          <span>
            <b>Deployment</b>
            <small>Tracked separately</small>
          </span>
        </div>
      </div>
    </>
  );
}

function Paths({
  lanes,
  height,
  afterActive,
  view,
}: {
  lanes: MapLane[];
  height: number;
  afterActive: boolean;
  view: VisualProps;
}) {
  const center = String(height / 2);
  const main = String(height / 2 - 56);
  return (
    <svg
      className="mq-map-wires"
      viewBox={"0 0 1000 " + String(height)}
      preserveAspectRatio="none"
      aria-hidden
    >
      {lanes.map((lane) => {
        const batch = lane.current?.batch ?? lane.entries[0]?.batch;
        if (
          !batch ||
          checkPhase(
            batch,
            view.trains.find((t) => t.id === batch.trainId)?.state,
          ) === "attention" ||
          batch.state === "cancelled"
        )
          return null;
        const start = String(lanes.length === 1 ? height / 2 : lane.y);
        return (
          <path
            key={lane.id}
            d={`M550 ${start} C610 ${start} 600 ${center} 670 ${center}`}
            data-current={lane.current !== undefined}
            data-dashed={phaseStatus(batch, "merge") !== "done"}
          />
        );
      })}
      <path
        d={`M670 ${center} C735 ${center} 711 ${main} 785 ${main}`}
        data-current={afterActive}
        data-dashed={!afterActive}
      />
    </svg>
  );
}

export function QueueMap(view: VisualProps) {
  const [expanded, expand] = useState(new Set<string>());
  const { lanes, height, offset, total, previous, next } = mapLayout(
    view.rows,
    view.selected,
    view.pr,
    expanded,
  );
  const batch = view.rows.find((row) => row.id === view.selected);
  if (!batch) return null;
  const evidence = afterMerge(view, batch);
  function toggle(id: string) {
    const open = new Set(expanded);
    if (!open.delete(id)) open.add(id);
    expand(open);
  }
  return (
    <section aria-label="Merge map" className="mq-map">
      {total > lanes.length && (
        <div className="mq-map-pages">
          <span>
            Groups {offset + 1}–{offset + lanes.length} of {total}
          </span>
          <Button
            disabled={!previous}
            onClick={() => {
              if (previous) view.choose(previous.id, primaryPull(previous));
            }}
          >
            <ChevronLeft size={14} aria-hidden />
            Previous groups
          </Button>
          <Button
            disabled={!next}
            onClick={() => {
              if (next) view.choose(next.id, primaryPull(next));
            }}
          >
            Next groups
            <ChevronRight size={14} aria-hidden />
          </Button>
        </div>
      )}
      <div className="mq-map-grid">
        <div className="mq-map-head">
          <span>Pull requests</span>
          <span>Checks · up to {view.maxParallelTrains} at once</span>
          <span>Merge · 1 at a time</span>
          <span>After merge · {evidence.subject}</span>
        </div>
        <div className="mq-map-body" style={{ minHeight: height }}>
          <Paths
            lanes={lanes}
            height={height}
            afterActive={evidence.active}
            view={view}
          />
          {lanes.map((lane) => (
            <Lane
              key={lane.id}
              lane={lane}
              view={view}
              toggle={() => {
                toggle(lane.id);
              }}
            />
          ))}
          <Gate batch={batch} view={view} evidence={evidence} />
        </div>
      </div>
    </section>
  );
}
