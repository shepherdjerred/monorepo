import { useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useNavigate, useSearch } from "@tanstack/react-router";
import {
  Chip,
  DataTable,
  FigureStrip,
  HeaderBar,
  Meter,
  Section,
  State,
  Tabs,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { useTRPC } from "@shepherdjerred/test-engine/client/trpc.ts";
import {
  LoadedRegion,
  TEST_CLASS_LABELS,
  TEST_CLASS_PIPS,
  WindowTabs,
  coverageSeverity,
  evalStatusSeverity,
  formatEvalMetric,
  formatMs,
  formatPct,
  statusSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import type {
  ReadinessMatrixClass,
  WindowDays,
  WorkspaceHealthRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import { WorkspaceInspectorSheet } from "./workspace-inspector-sheet.tsx";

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

function buildWorkspaceColumns(
  onSelect: (workspace: string) => void,
): readonly DataTableColumn<WorkspaceHealthRow>[] {
  return [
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
            onSelect(row.workspace);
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

  const query = Loaded.fromQuery(
    useQuery(trpc.overview.workspaces.queryOptions({ windowDays })),
  );
  const allRows: readonly WorkspaceHealthRow[] = Loaded.getOrElse(query, []);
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

  const columns = buildWorkspaceColumns(setSelectedWorkspaceName);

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
          <LoadedRegion
            value={query}
            loading="Loading workspace health…"
            errorLabel="workspace health"
          >
            {() =>
              filteredRows.length === 0 ? (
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
                  keyboardNavigation
                  exportFilename="test-engine-workspaces"
                  searchText={(row) =>
                    `${row.workspace} ${row.classes.map((entry) => entry.testClass).join(" ")} ${row.evals.map((entry) => entry.suite).join(" ")}`
                  }
                  searchPlaceholder="Filter workspaces…"
                  defaultSort={{ key: "flakyCount", direction: "descending" }}
                />
              )
            }
          </LoadedRegion>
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
