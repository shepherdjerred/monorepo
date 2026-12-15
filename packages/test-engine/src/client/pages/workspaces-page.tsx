import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import {
  Button,
  Chip,
  DataTable,
  FigureStrip,
  HeaderBar,
  Meter,
  RelativeTime,
  Section,
  Sheet,
  State,
  StatusGlyph,
  Tabs,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  EVAL_CADENCE_LABELS,
  TEST_CLASS_LABELS,
  TEST_CLASS_PIPS,
  TRIGGER_SHORT_LABELS,
  WindowTabs,
  coverageSeverity,
  evalStatusSeverity,
  formatEvalMetric,
  formatMs,
  formatPct,
  statusSeverity,
  triggerSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  ReadinessMatrixClass,
  WindowDays,
  WorkspaceHealthRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const CLASS_FILTER_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "all", label: "All" },
  { value: "unit", label: "Unit" },
  { value: "integration", label: "Integration" },
  { value: "browser", label: "Browser" },
  { value: "e2e", label: "E2E" },
  { value: "smoke", label: "Smoke" },
  { value: "design-audit", label: "Design audit" },
  { value: "evals", label: "Evals" },
];

function matchesClassFilter(
  row: WorkspaceHealthRow,
  classFilter: string,
): boolean {
  if (classFilter === "all") return true;
  if (classFilter === "evals") return row.evals.length > 0;
  return row.classes.some((item) => item.testClass === classFilter);
}

function WorkspaceClassPips({
  row,
}: {
  readonly row: WorkspaceHealthRow;
}): React.JSX.Element {
  return (
    <span className="te-pip-row" aria-label="Test classes">
      {row.classes.map((entry) => (
        <span
          key={entry.testClass}
          className="te-pip"
          data-severity={statusSeverity(entry.status)}
          title={`${TEST_CLASS_LABELS[entry.testClass]} (${entry.status}) · ${entry.workflow} (${String(entry.caseCount)} cases)`}
        >
          {TEST_CLASS_PIPS[entry.testClass]}
        </span>
      ))}
      {row.evals.map((entry) => {
        const evalKey: ReadinessMatrixClass = "evals";
        return (
          <span
            key={`eval:${entry.suite}`}
            className="te-pip"
            data-severity={evalStatusSeverity(entry.status)}
            title={`Eval ${entry.suite} (${entry.status}): ${formatEvalMetric(entry.primaryMetricValue, entry.primaryMetricUnit)}`}
          >
            {TEST_CLASS_PIPS[evalKey]}
          </span>
        );
      })}
    </span>
  );
}

function WorkspaceInspectorSheet({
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

export function WorkspacesPage(): React.JSX.Element {
  const trpc = useTRPC();
  const navigate = useNavigate();
  const search = useSearch({ from: "/workspaces" });
  const windowDays: WindowDays = search.window;
  const [classFilter, setClassFilter] = useState("all");
  const [selectedWorkspaceName, setSelectedWorkspaceName] = useState<
    string | null
  >(null);

  const query = useQuery(trpc.overview.workspaces.queryOptions({ windowDays }));
  const allRows = query.data ?? [];
  const filteredRows = allRows.filter((row) =>
    matchesClassFilter(row, classFilter),
  );
  const selectedWorkspace =
    selectedWorkspaceName === null
      ? null
      : (allRows.find((row) => row.workspace === selectedWorkspaceName) ??
        null);

  const healthyCount = allRows.filter(
    (row) =>
      row.classes.every((entry) => entry.status === "passed") &&
      row.evals.every((entry) => entry.status === "passed"),
  ).length;
  const flakyWorkspaceCount = allRows.filter(
    (row) => row.flakyCount > 0,
  ).length;
  const coveredRows = allRows.filter((row) => row.unitCoveragePct !== null);
  const avgUnitCov =
    coveredRows.length === 0
      ? null
      : coveredRows.reduce((sum, row) => sum + (row.unitCoveragePct ?? 0), 0) /
        coveredRows.length;

  const columns: readonly DataTableColumn<WorkspaceHealthRow>[] = [
    {
      key: "workspace",
      header: "Workspace",
      fill: true,
      sortValue: (row) => row.workspace,
      render: (row) => (
        <button
          type="button"
          className="te-workspace-trigger"
          onClick={() => {
            setSelectedWorkspaceName(row.workspace);
          }}
        >
          {row.workspace}
        </button>
      ),
    },
    {
      key: "classes",
      header: "Classes",
      sortValue: (row) => row.classes.length + row.evals.length,
      render: (row) => <WorkspaceClassPips row={row} />,
    },
    {
      key: "unitCoverage",
      header: "Unit cov",
      align: "right",
      sortValue: (row) => row.unitCoveragePct ?? -1,
      render: (row) =>
        row.unitCoveragePct === null ? (
          <span className="te-subtle">—</span>
        ) : (
          <Meter
            value={row.unitCoveragePct}
            max={100}
            severity={coverageSeverity(row.unitCoveragePct)}
            label={`${row.workspace} unit coverage`}
            text={formatPct(row.unitCoveragePct)}
          />
        ),
    },
    {
      key: "browserCoverage",
      header: "Browser",
      align: "right",
      sortValue: (row) => row.browserCoveragePct ?? -1,
      render: (row) => (
        <span className="te-mono">{formatPct(row.browserCoveragePct)}</span>
      ),
    },
    {
      key: "extendedCoverage",
      header: "Extended",
      align: "right",
      sortValue: (row) => row.extendedCoveragePct ?? -1,
      render: (row) => (
        <span className="te-mono">{formatPct(row.extendedCoveragePct)}</span>
      ),
    },
    {
      key: "flakyCount",
      header: "Flakes",
      align: "right",
      sortValue: (row) => row.flakyCount,
      render: (row) =>
        row.flakyCount === 0 ? (
          <span className="te-subtle">0</span>
        ) : (
          <Chip severity="warning">{row.flakyCount}</Chip>
        ),
    },
    {
      key: "p95",
      header: "p95",
      align: "right",
      sortValue: (row) => row.p95DurationMs,
      render: (row) => (
        <span className="te-mono">{formatMs(row.p95DurationMs)}</span>
      ),
    },
  ];

  return (
    <>
      <HeaderBar
        title="Workspaces"
        meta={`${String(allRows.length)} workspaces · Last ${String(windowDays)} days`}
        tabs={
          <WindowTabs
            value={windowDays}
            onChange={(next) => {
              void navigate({ to: "/workspaces", search: { window: next } });
            }}
          />
        }
      />
      <main id="main" className="te-stack">
        <FigureStrip
          label="Workspace health summary"
          figures={[
            {
              label: "Workspaces tracked",
              value: formatCount(allRows.length),
            },
            {
              label: "All classes green",
              value: formatCount(healthyCount),
              hint: `of ${formatCount(allRows.length)}`,
              severity:
                allRows.length === 0
                  ? "unknown"
                  : healthyCount === allRows.length
                    ? "ok"
                    : "warning",
            },
            {
              label: "With flakes",
              value: formatCount(flakyWorkspaceCount),
              severity: flakyWorkspaceCount === 0 ? "ok" : "warning",
            },
            {
              label: "Mean unit coverage",
              value: formatPct(avgUnitCov),
              severity: coverageSeverity(avgUnitCov),
            },
          ]}
        />

        <Section
          title="Workspace health"
          count={filteredRows.length}
          actions={
            <span className="te-subtle">
              Click any workspace to open the inspector
            </span>
          }
        >
          <div className="te-filter-strip">
            <Tabs
              label="Filter by test class"
              value={classFilter}
              onChange={setClassFilter}
              options={CLASS_FILTER_OPTIONS}
            />
            <span className="te-subtle te-mono">
              U=Unit · I=Int · B=Browser · E=E2E · S=Smoke · D=Audit · V=Eval
            </span>
          </div>
          {query.isPending ? (
            <State kind="loading">Loading workspace health…</State>
          ) : query.isError ? (
            <State kind="error">
              Failed to load workspace health: {query.error.message}
            </State>
          ) : filteredRows.length === 0 ? (
            <State kind="empty">
              No workspaces match the selected test class filter.
            </State>
          ) : (
            <DataTable
              caption="Workspace health by test class and nightly coverage"
              hideCaption
              rows={filteredRows}
              rowKey={(row) => row.workspace}
              columns={columns}
              searchText={(row) =>
                `${row.workspace} ${row.classes.map((entry) => entry.testClass).join(" ")} ${row.evals.map((entry) => entry.suite).join(" ")}`
              }
              searchPlaceholder="Filter workspaces…"
              defaultSort={{ key: "flakyCount", direction: "descending" }}
            />
          )}
        </Section>
      </main>

      <WorkspaceInspectorSheet
        workspace={selectedWorkspace}
        windowDays={windowDays}
        onClose={() => {
          setSelectedWorkspaceName(null);
        }}
      />
    </>
  );
}
