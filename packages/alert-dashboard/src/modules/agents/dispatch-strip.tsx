import {
  ACTIVE_ASSIGNMENT_STATUSES,
  type AgentAssignmentRecord,
  type AssignmentStatus,
  type WorkerSummary,
} from "@shepherdjerred/agents/contract";
import { Chip, CopyButton, StatusGlyph } from "@shepherdjerred/console-ui";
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

type WorkerAlert = {
  readonly label: string;
  readonly severity: "warning" | "error";
};

function formatProcs(count: number): string {
  return count >= 1000
    ? `${(count / 1000).toFixed(1)}k`
    : String(Math.round(count));
}

function diskAlertForThreshold(params: {
  readonly pct: number | null;
  readonly gb: number | null;
  readonly pctLimit: number;
  readonly gbLimit: number;
  readonly severity: "warning" | "error";
}): WorkerAlert | null {
  if (params.gb !== null && params.gb <= params.gbLimit) {
    return {
      label: `Disk ${String(Math.round(params.gb))}GB free`,
      severity: params.severity,
    };
  }
  if (params.pct !== null && params.pct >= params.pctLimit) {
    return {
      label: `Disk ${String(Math.round(params.pct))}%`,
      severity: params.severity,
    };
  }
  return null;
}

function diskAlertFor(worker: WorkerSummary): WorkerAlert | null {
  const pct = worker.diskUsedPct ?? null;
  const gb = worker.diskFreeGb ?? null;
  return (
    diskAlertForThreshold({
      pct,
      gb,
      pctLimit: 95,
      gbLimit: 15,
      severity: "error",
    }) ??
    diskAlertForThreshold({
      pct,
      gb,
      pctLimit: 85,
      gbLimit: 30,
      severity: "warning",
    })
  );
}

const THRESHOLD_ALERTS: readonly {
  readonly read: (w: WorkerSummary) => number | null;
  readonly warn: number;
  readonly error: number;
  readonly format: (v: number) => string;
}[] = [
  {
    read: (w) => w.inodeUsedPct ?? null,
    warn: 80,
    error: 90,
    format: (v) => `Inodes ${String(Math.round(v))}%`,
  },
  {
    read: (w) => w.iowaitPct ?? null,
    warn: 20,
    error: 40,
    format: (v) => `IO ${String(Math.round(v))}%`,
  },
  {
    read: (w) => w.processCount ?? null,
    warn: 2000,
    error: 3500,
    format: (v) => `Procs ${formatProcs(v)}`,
  },
];

function collectWorkerAlerts(worker: WorkerSummary): readonly WorkerAlert[] {
  const alerts: WorkerAlert[] = [];
  if (worker.memoryPressure === "critical") {
    alerts.push({ label: "Mem critical", severity: "error" });
  } else if (worker.memoryPressure === "warn") {
    alerts.push({ label: "Mem tight", severity: "warning" });
  }
  const disk = diskAlertFor(worker);
  if (disk !== null) alerts.push(disk);
  for (const check of THRESHOLD_ALERTS) {
    const val = check.read(worker);
    if (val !== null && val >= check.warn) {
      alerts.push({
        label: check.format(val),
        severity: val >= check.error ? "error" : "warning",
      });
    }
  }
  const load1m = worker.loadAvg1m ?? null;
  if (
    load1m !== null &&
    worker.cpuCores !== null &&
    worker.cpuCores > 0 &&
    load1m / worker.cpuCores >= 1.25
  ) {
    alerts.push({
      label: `Load ${(load1m / worker.cpuCores).toFixed(1)}x`,
      severity: "warning",
    });
  }
  return alerts;
}

export function workerSeverity(worker: WorkerSummary): Severity {
  if (!worker.online) return "error";
  const alerts = collectWorkerAlerts(worker);
  if (alerts.some((a) => a.severity === "error")) return "error";
  if ((worker.cpuUtilPct ?? 0) >= 90 || (worker.memoryUsedPct ?? 0) >= 90) {
    return "error";
  }
  if (
    worker.saturated ||
    alerts.length > 0 ||
    (worker.cpuUtilPct ?? 0) >= 75 ||
    (worker.memoryUsedPct ?? 0) >= 75
  ) {
    return "warning";
  }
  return "ok";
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

function formatPct(value: number | null | undefined): string | null {
  return value === null || value === undefined
    ? null
    : `${String(Math.round(value))}%`;
}

function formatCpuLine(worker: WorkerSummary): string | null {
  if (worker.cpuUtilPct === null) return null;
  const cores =
    worker.cpuCores === null ? "" : ` of ${String(worker.cpuCores)} cores`;
  const load =
    worker.loadAvg1m == null
      ? ""
      : ` (load 1m: ${worker.loadAvg1m.toFixed(1)})`;
  return `CPU ${String(Math.round(worker.cpuUtilPct))}%${cores}${load}`;
}

function formatRamLine(worker: WorkerSummary): string | null {
  if (worker.memoryUsedPct === null) return null;
  const free =
    worker.freeMemoryMb === null
      ? ""
      : ` · ${String(Math.round(worker.freeMemoryMb / 1024))} GB free`;
  const press = worker.memoryPressure ? ` (${worker.memoryPressure})` : "";
  return `RAM ${String(Math.round(worker.memoryUsedPct))}%${free}${press}`;
}

function formatDiskLine(worker: WorkerSummary): string | null {
  if (worker.diskUsedPct == null) return null;
  const free =
    worker.diskFreeGb == null
      ? ""
      : ` · ${String(Math.round(worker.diskFreeGb))} GB free`;
  const inodes =
    worker.inodeUsedPct == null
      ? ""
      : ` · Inodes ${String(Math.round(worker.inodeUsedPct))}%`;
  return `Disk ${String(Math.round(worker.diskUsedPct))}%${free}${inodes}`;
}

function workerTooltip(worker: WorkerSummary): string {
  const lines = [
    formatCpuLine(worker),
    formatRamLine(worker),
    formatDiskLine(worker),
    worker.iowaitPct == null
      ? null
      : `I/O wait ${String(Math.round(worker.iowaitPct))}%`,
    worker.processCount == null
      ? null
      : `Processes: ${worker.processCount.toLocaleString()}`,
    worker.onBattery === true ? "On battery" : null,
  ].filter((line) => line !== null);
  return lines.join("\n");
}

function WorkerCard({
  worker,
}: {
  readonly worker: WorkerSummary;
}): React.JSX.Element {
  const cpu = formatPct(worker.cpuUtilPct);
  const ram = formatPct(worker.memoryUsedPct);
  const disk = formatPct(worker.diskUsedPct);
  const alerts = collectWorkerAlerts(worker);
  const diskAlert = alerts.find((a) => a.label.startsWith("Disk "));
  const nonDiskAlerts = alerts.filter((a) => !a.label.startsWith("Disk "));
  return (
    <li className="hub-dispatch-card" title={workerTooltip(worker)}>
      <StatusGlyph
        severity={workerSeverity(worker)}
        label={worker.online ? "Online" : "Offline"}
      />
      <span className="hub-dispatch-worker-name">{worker.label}</span>
      {cpu === null ? null : <Chip label="CPU" value={cpu} />}
      {ram === null ? null : <Chip label="RAM" value={ram} />}
      {disk === null ? null : (
        <Chip
          label="Disk"
          value={
            worker.diskFreeGb === null || worker.diskFreeGb === undefined
              ? disk
              : `${disk} (${String(Math.round(worker.diskFreeGb))}G)`
          }
          {...(diskAlert === undefined ? {} : { severity: diskAlert.severity })}
        />
      )}
      <Chip label="Agents" value={worker.activeAgents} />
      {nonDiskAlerts.map((alert) => (
        <Chip key={alert.label} severity={alert.severity}>
          {alert.label}
        </Chip>
      ))}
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
                <CopyButton
                  text="toolkit agent queue --json"
                  label="Copy queue CLI"
                  variant="text"
                />
              </div>
            ) : null}
          </section>
        );
      }}
    </LoadingBlock>
  );
}
