import {
  ACTIVE_ASSIGNMENT_STATUSES,
  type AgentAssignmentRecord,
  type AssignmentStatus,
  type WorkerSummary,
} from "@shepherdjerred/agents/contract";
import { Chip, StatusGlyph } from "@shepherdjerred/console-ui";
import type { Severity } from "@shepherdjerred/console-ui/tokens.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";

import { StaleNotice } from "#client/stale-notice.tsx";

import { dispatchStatusQuery } from "./api.ts";

const TRACKER_ISSUE_BASE_URL = "https://tracker.tailnet-1a49.ts.net/issues";

const ACTIVE_STATUS_SET: ReadonlySet<AssignmentStatus> = new Set(
  ACTIVE_ASSIGNMENT_STATUSES,
);

const ASSIGNMENT_STATUS_LABEL: Readonly<Record<AssignmentStatus, string>> = {
  queued: "Queued",
  dispatching: "Dispatching",
  running: "Running",
  needs_human: "Needs human",
  pr_ready: "PR ready",
  completed: "Completed",
  failed: "Failed",
  cancelled: "Cancelled",
};

function workerSeverity(worker: WorkerSummary): Severity {
  if (!worker.online) return "error";
  return worker.saturated ? "warning" : "ok";
}

function assignmentSeverity(status: AssignmentStatus): Severity {
  switch (status) {
    case "running":
    case "pr_ready":
    case "completed":
      return "ok";
    case "needs_human":
      return "warning";
    case "failed":
      return "error";
    case "queued":
    case "dispatching":
      return "info";
    case "cancelled":
      return "unknown";
  }
}

function formatPct(value: number | null): string | null {
  return value === null ? null : `${String(Math.round(value))}%`;
}

function WorkerCard({
  worker,
}: {
  readonly worker: WorkerSummary;
}): React.JSX.Element {
  const cpu = formatPct(worker.cpuUtilPct);
  const ram = formatPct(worker.memoryUsedPct);
  return (
    <li className="hub-dispatch-card">
      <StatusGlyph
        severity={workerSeverity(worker)}
        label={worker.online ? "Online" : "Offline"}
      />
      <span className="hub-dispatch-worker-name">{worker.label}</span>
      {cpu === null ? null : <Chip label="CPU" value={cpu} />}
      {ram === null ? null : <Chip label="RAM" value={ram} />}
      <Chip label="Agents" value={worker.activeAgents} />
      {worker.activeLocks.map((lock) => (
        <Chip key={lock} severity="warning">
          {lock}
        </Chip>
      ))}
    </li>
  );
}

function QueueAssignmentCard({
  assignment,
}: {
  readonly assignment: AgentAssignmentRecord;
}): React.JSX.Element {
  const provider = assignment.provider ?? assignment.requestedProvider;
  const worker = assignment.workerMachine ?? assignment.requestedWorker;
  const href = `${TRACKER_ISSUE_BASE_URL}/${encodeURIComponent(assignment.issueIdentifier)}`;
  return (
    <li className="hub-dispatch-card">
      <a
        href={href}
        target="_blank"
        rel="noreferrer"
        className="hub-agents-link"
      >
        {assignment.issueIdentifier}
      </a>
      <Chip severity={assignmentSeverity(assignment.status)}>
        {ASSIGNMENT_STATUS_LABEL[assignment.status]}
      </Chip>
      <Chip>{provider}</Chip>
      {worker === null ? null : <Chip>{worker}</Chip>}
    </li>
  );
}

export function HubDispatchStrip(): React.JSX.Element {
  const query = useQuery(dispatchStatusQuery());
  return (
    <LoadingBlock
      values={{ status: Loaded.fromQuery(query, ["dispatch"]) }}
      fallback={null}
      renderError={() => null}
    >
      {({ status }, meta) => {
        const activeQueue = status.activeAssignments.filter((item) =>
          ACTIVE_STATUS_SET.has(item.status),
        );
        if (status.workers.length === 0 && activeQueue.length === 0) {
          return null;
        }
        return (
          <section aria-label="Workers & Queue" className="hub-dispatch-strip">
            <StaleNotice errors={meta.errors} label="Workers & queue" />
            {status.workers.length > 0 ? (
              <div className="hub-dispatch-row">
                <span className="hub-dispatch-label">Workers</span>
                <ul className="hub-dispatch-list" role="list">
                  {status.workers.map((worker) => (
                    <WorkerCard key={worker.id} worker={worker} />
                  ))}
                </ul>
              </div>
            ) : null}
            {activeQueue.length > 0 ? (
              <div className="hub-dispatch-row">
                <span className="hub-dispatch-label">Queue</span>
                <ul className="hub-dispatch-list" role="list">
                  {activeQueue.map((assignment) => (
                    <QueueAssignmentCard
                      key={assignment.id}
                      assignment={assignment}
                    />
                  ))}
                </ul>
              </div>
            ) : null}
          </section>
        );
      }}
    </LoadingBlock>
  );
}
