import { Link } from "@tanstack/react-router";
import {
  Button,
  Chip,
  Meter,
  RelativeTime,
  Sheet,
  StatusGlyph,
  formatCount,
} from "@shepherdjerred/console-ui";
import {
  EVAL_CADENCE_LABELS,
  TEST_CLASS_LABELS,
  TRIGGER_SHORT_LABELS,
  coverageSeverity,
  evalStatusSeverity,
  formatEvalMetric,
  formatMs,
  formatPct,
  statusSeverity,
  triggerSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  WindowDays,
  WorkspaceHealthRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export function WorkspaceInspectorSheet({
  workspace,
  windowDays,
  onClose,
}: {
  readonly workspace: WorkspaceHealthRow | null;
  readonly windowDays: WindowDays;
  readonly onClose: () => void;
}): React.JSX.Element {
  return (
    <Sheet
      open={workspace !== null}
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      side="right"
      size="lg"
      title={workspace?.workspace ?? "Workspace inspector"}
      description={
        workspace === null
          ? undefined
          : `${String(workspace.classes.length)} test class${workspace.classes.length === 1 ? "" : "es"} · ${formatCount(workspace.totalExecutions)} executions · p95 ${formatMs(workspace.p95DurationMs)}`
      }
      actions={
        workspace === null ? undefined : (
          <div className="te-inline-wrap">
            <Link
              to="/flakes"
              search={{ window: windowDays, workspace: workspace.workspace }}
              className="te-link"
            >
              View flakes
            </Link>
            <Link
              to="/slow"
              search={{ window: windowDays, workspace: workspace.workspace }}
              className="te-link"
            >
              View slowest
            </Link>
            <Button onClick={onClose}>Close</Button>
          </div>
        )
      }
    >
      {workspace === null ? null : (
        <div className="te-inspector-stack">
          <div className="te-inspector-group">
            <span className="te-inspector-heading">Latest runs by class</span>
            {workspace.classes.length === 0 ? (
              <span className="te-subtle">No test runs in this window.</span>
            ) : (
              workspace.classes.map((entry) => (
                <div key={entry.testClass} className="te-kv-row">
                  <div className="te-inline-wrap">
                    <StatusGlyph
                      severity={statusSeverity(entry.status)}
                      label={
                        <span className="te-case-name">
                          {TEST_CLASS_LABELS[entry.testClass]}
                        </span>
                      }
                    />
                    <Chip severity={triggerSeverity(entry.trigger)}>
                      {TRIGGER_SHORT_LABELS[entry.trigger]}
                    </Chip>
                    <span className="te-subtle te-mono">
                      {formatCount(entry.caseCount)}{" "}
                      {entry.caseCount === 1 ? "case" : "cases"}
                    </span>
                  </div>
                  <div className="te-inline">
                    <span className="te-subtle">
                      <RelativeTime value={entry.startedAt} />
                    </span>
                    <Link
                      to="/runs/$runId"
                      params={{ runId: entry.runId }}
                      className="te-link"
                    >
                      Run
                    </Link>
                  </div>
                </div>
              ))
            )}
          </div>

          <div className="te-inspector-group">
            <span className="te-inspector-heading">
              Nightly 3-scope coverage
            </span>
            {(
              [
                ["Unit", workspace.unitCoveragePct, "unit"],
                ["Browser", workspace.browserCoveragePct, "browser"],
                ["Extended", workspace.extendedCoveragePct, "extended"],
              ] as const
            ).map(([label, pct, scope]) => (
              <div key={scope} className="te-kv-row">
                <Link
                  to="/coverage"
                  search={{ window: windowDays, scope }}
                  className="te-link"
                >
                  {label}
                </Link>
                {pct === null ? (
                  <span className="te-subtle">Not measured</span>
                ) : (
                  <Meter
                    value={pct}
                    max={100}
                    severity={coverageSeverity(pct)}
                    label={`${workspace.workspace} ${label} coverage`}
                    text={formatPct(pct)}
                  />
                )}
              </div>
            ))}
          </div>

          <div className="te-inspector-group">
            <span className="te-inspector-heading">Eval scorecards</span>
            {workspace.evals.length === 0 ? (
              <span className="te-subtle">
                No eval suites linked to this workspace.
              </span>
            ) : (
              workspace.evals.map((entry) => (
                <div key={entry.suite} className="te-kv-row">
                  <div className="te-inline-wrap">
                    <StatusGlyph
                      severity={evalStatusSeverity(entry.status)}
                      hideLabel
                    />
                    <Link
                      to="/evals"
                      search={{ window: windowDays }}
                      className="te-link"
                    >
                      {entry.suite}
                    </Link>
                    <Chip
                      severity={
                        entry.cadence === "scheduled" ? "info" : "unknown"
                      }
                    >
                      {EVAL_CADENCE_LABELS[entry.cadence]}
                    </Chip>
                    {entry.stale ? <Chip severity="warning">Stale</Chip> : null}
                  </div>
                  <span className="te-mono">
                    {formatEvalMetric(
                      entry.primaryMetricValue,
                      entry.primaryMetricUnit,
                    )}
                  </span>
                </div>
              ))
            )}
          </div>
        </div>
      )}
    </Sheet>
  );
}
