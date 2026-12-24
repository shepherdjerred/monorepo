import type { ReactElement } from "react";
import type {
  RunManifest,
  RunSummary,
} from "@shepherdjerred/pr-fleet-controller/src/domain/run-events.ts";
import type { FleetSnapshot } from "@shepherdjerred/pr-fleet-controller/src/domain/schemas.ts";
import type { FleetProgress, RunStatus } from "#lib/run-view";

function statusLabel(runStatus: RunStatus, summary: RunSummary | null): string {
  if (runStatus === "completed") {
    return "completed";
  }
  if (runStatus === "failed") {
    return "failed";
  }
  return summary === null ? "live" : summary.status;
}

function Count({
  label,
  value,
}: {
  label: string;
  value: number;
}): ReactElement {
  return (
    <div className="count">
      <span className="count-value">{value}</span>
      <span className="count-label">{label}</span>
    </div>
  );
}

export function Header({
  manifest,
  summary,
  fleet,
  progress,
  runStatus,
  connected,
  error,
}: {
  manifest: RunManifest | null;
  summary: RunSummary | null;
  fleet: FleetSnapshot | null;
  progress: FleetProgress;
  runStatus: RunStatus;
  connected: boolean;
  error: string | null;
}): ReactElement {
  const label = statusLabel(runStatus, summary);
  const repeatedFailures = [...progress.failures.values()].filter(
    (count) => count > 1,
  ).length;
  return (
    <header className="app-header">
      <div className="app-title">
        <h1>PR Fleet</h1>
        <span className={`pill pill-${label}`}>{label}</span>
        <span
          className={`dot ${connected ? "dot-live" : "dot-off"}`}
          title={connected ? "streaming" : "disconnected"}
        />
        {error === null ? null : (
          <span className="pill pill-failed" title={error}>
            event stream error — view may be incomplete
          </span>
        )}
      </div>
      <div className="app-meta">
        {manifest === null ? null : (
          <>
            <span className="mono">{manifest.model}</span>
            <span className="sep">·</span>
            <span className="mono">
              {manifest.controllerCommit.slice(0, 8)}
            </span>
            {manifest.author === null ? null : (
              <>
                <span className="sep">·</span>
                <span className="mono">author:{manifest.author}</span>
              </>
            )}
          </>
        )}
      </div>
      {fleet === null ? null : (
        <div className="counts">
          <Count label="open" value={fleet.open} />
          <Count label="green" value={fleet.green} />
          <Count label="active" value={fleet.active} />
          <Count label="queued" value={fleet.queued} />
          <Count label="pending" value={fleet.pending} />
          <Count label="waiting" value={fleet.waiting} />
          <Count label="paused" value={fleet.paused} />
          <Count label="setups" value={progress.setupsCompleted} />
          <Count label="published" value={progress.publicationsConfirmed} />
          <Count label="lease denials" value={progress.leaseDenials} />
          <Count label="repeated" value={repeatedFailures} />
        </div>
      )}
    </header>
  );
}
