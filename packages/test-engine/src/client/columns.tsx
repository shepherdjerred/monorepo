import { Link } from "@tanstack/react-router";
import {
  Chip,
  Meter,
  RelativeTime,
  StatusGlyph,
  formatCount,
  type DataTableColumn,
  type DataTableFilter,
} from "@shepherdjerred/console-ui";
import {
  RunnerKindSchema,
  TestClassSchema,
  TriggerKindSchema,
  type FlakyTestRow,
  type RunnerKind,
  type TestClass,
  type TriggerKind,
  type WorkspaceCoverageRow,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";
import {
  TEST_CLASS_LABELS,
  TRIGGER_SHORT_LABELS,
  coverageSeverity,
  flakeSeverity,
  formatMs,
  formatPct,
  shortSha,
  statusSeverity,
  triggerSeverity,
} from "./ui-helpers.tsx";

export type TestCaseIdentity = {
  readonly workspace: string;
  readonly suiteName: string;
  readonly caseName: string;
};

export function testCaseColumn<
  T extends TestCaseIdentity,
>(): DataTableColumn<T> {
  return {
    key: "test",
    header: "Test case",
    fill: true,
    sortValue: (row) => row.caseName,
    render: (row) => (
      <div className="te-case-cell">
        <span className="te-case-name">{row.caseName}</span>
        <span className="te-case-suite">
          {row.workspace} · {row.suiteName}
        </span>
      </div>
    ),
  };
}

export function runnerColumn<
  T extends { readonly runner: string },
>(): DataTableColumn<T> {
  return {
    key: "runner",
    header: "Runner",
    sortValue: (row) => row.runner,
    render: (row) => <Chip>{row.runner}</Chip>,
  };
}

export function testClassColumn<
  T extends { readonly testClass: TestClass },
>(): DataTableColumn<T> {
  return {
    key: "testClass",
    header: "Class",
    sortValue: (row) => row.testClass,
    render: (row) => <Chip>{TEST_CLASS_LABELS[row.testClass]}</Chip>,
  };
}

export function triggerColumn<
  T extends { readonly trigger: TriggerKind },
>(): DataTableColumn<T> {
  return {
    key: "trigger",
    header: "Trigger",
    sortValue: (row) => row.trigger,
    render: (row) => (
      <Chip severity={triggerSeverity(row.trigger)}>
        {TRIGGER_SHORT_LABELS[row.trigger]}
      </Chip>
    ),
  };
}

export function statusColumn<
  T extends { readonly status: string },
>(): DataTableColumn<T> {
  return {
    key: "status",
    header: "Status",
    sortValue: (row) => row.status,
    render: (row) => (
      <StatusGlyph severity={statusSeverity(row.status)} label={row.status} />
    ),
  };
}

export function pipelineLinkColumn<
  T extends { readonly pipelineNumber: number; readonly workflow: string },
>(getRunId: (row: T) => string): DataTableColumn<T> {
  return {
    key: "pipeline",
    header: "Pipeline",
    sortValue: (row) => row.pipelineNumber,
    render: (row) => (
      <Link
        to="/runs/$runId"
        params={{ runId: getRunId(row) }}
        className="te-link te-mono"
      >
        #{row.pipelineNumber} {row.workflow}
      </Link>
    ),
  };
}

export function branchCommitColumn<
  T extends {
    readonly branch: string;
    readonly commitSha: string;
    readonly prNumber?: number | null;
  },
>(
  options: {
    readonly header?: string;
    readonly showPr?: boolean;
    readonly fill?: boolean;
  } = {},
): DataTableColumn<T> {
  const { header = "Branch", showPr = false, fill = true } = options;
  return {
    key: "branch",
    header,
    fill,
    sortValue: (row) => row.branch,
    render: (row) => (
      <span className="te-inline">
        <span>{row.branch}</span>
        <span className="te-mono te-subtle">{shortSha(row.commitSha)}</span>
        {showPr && row.prNumber !== null && row.prNumber !== undefined ? (
          <Chip>PR #{row.prNumber}</Chip>
        ) : null}
      </span>
    ),
  };
}

export function durationColumn<T extends { readonly durationMs: number }>(
  key = "duration",
): DataTableColumn<T> {
  return {
    key,
    header: "Duration",
    align: "right",
    sortValue: (row) => row.durationMs,
    render: (row) => (
      <span className="te-mono">{formatMs(row.durationMs)}</span>
    ),
  };
}

export function relativeTimeColumn<T>(
  key: string,
  header: string,
  getValue: (row: T) => string,
): DataTableColumn<T> {
  return {
    key,
    header,
    align: "right",
    sortValue: getValue,
    render: (row) => <RelativeTime value={getValue(row)} />,
  };
}

export function flakyBaseColumns(
  countsHeader: string,
): readonly DataTableColumn<FlakyTestRow>[] {
  return [
    testCaseColumn<FlakyTestRow>(),
    runnerColumn<FlakyTestRow>(),
    {
      key: "flakeRate",
      header: "Flake rate",
      align: "right",
      sortValue: (row) => row.flakeRate,
      render: (row) => (
        <Chip severity={flakeSeverity(row.flakeRate)}>
          {formatPct(row.flakeRate)}
        </Chip>
      ),
    },
    {
      key: "flakyExecutions",
      header: countsHeader,
      align: "right",
      sortValue: (row) => row.flakyExecutions,
      render: (row) => (
        <span className="te-mono">
          {row.flakyExecutions} / {row.totalExecutions}
        </span>
      ),
    },
  ];
}

export function workspaceFormatColumns<
  T extends { readonly workspace: string; readonly format: string },
>(): readonly DataTableColumn<T>[] {
  return [
    {
      key: "workspace",
      header: "Workspace",
      fill: true,
      sortValue: (row) => row.workspace,
      render: (row) => <span className="te-case-name">{row.workspace}</span>,
    },
    {
      key: "format",
      header: "Format",
      sortValue: (row) => row.format,
      render: (row) => <Chip>{row.format}</Chip>,
    },
  ];
}

export function workspaceCoverageColumns(
  options: {
    readonly includeUpdated?: boolean;
    readonly showLineCounts?: boolean;
  } = {},
): readonly DataTableColumn<WorkspaceCoverageRow>[] {
  const { includeUpdated = false, showLineCounts = false } = options;
  const cols: DataTableColumn<WorkspaceCoverageRow>[] = [
    ...workspaceFormatColumns<WorkspaceCoverageRow>(),
    {
      key: "linePct",
      header: "Lines",
      align: "right",
      sortValue: (row) => row.linePct,
      render: (row) => (
        <Meter
          value={row.linePct}
          max={100}
          severity={coverageSeverity(row.linePct)}
          label={`${row.workspace} line coverage`}
          text={
            showLineCounts
              ? `${formatPct(row.linePct)} (${formatCount(row.linesCovered)}/${formatCount(row.linesTotal)})`
              : formatPct(row.linePct)
          }
        />
      ),
    },
    {
      key: "functionPct",
      header: "Functions",
      align: "right",
      sortValue: (row) => row.functionPct,
      render: (row) => (
        <span className="te-mono">
          {row.functionsTotal === 0 ? "—" : formatPct(row.functionPct)}
        </span>
      ),
    },
    {
      key: "branchPct",
      header: "Branches",
      align: "right",
      sortValue: (row) => row.branchPct,
      render: (row) => (
        <span className="te-mono">
          {row.branchesTotal === 0 ? "—" : formatPct(row.branchPct)}
        </span>
      ),
    },
  ];
  if (includeUpdated) {
    cols.push(
      relativeTimeColumn("startedAt", "Updated", (row) => row.startedAt),
    );
  }
  return cols;
}

const RUNNER_OPTIONS = [
  { value: "", label: "All runners" },
  ...RunnerKindSchema.options.map((runner) => ({
    value: runner,
    label: runner,
  })),
];

const TEST_CLASS_OPTIONS = [
  { value: "", label: "All classes" },
  ...TestClassSchema.options.map((testClass) => ({
    value: testClass,
    label: TEST_CLASS_LABELS[testClass],
  })),
];

const TRIGGER_OPTIONS = [
  { value: "", label: "All triggers" },
  ...TriggerKindSchema.options.map((trigger) => ({
    value: trigger,
    label: TRIGGER_SHORT_LABELS[trigger],
  })),
];

export function buildRunnerFilter(
  current: RunnerKind | undefined,
  onSelect: (runner: RunnerKind | undefined) => void,
): DataTableFilter {
  return {
    key: "runner",
    label: "Runner",
    value: current ?? "",
    defaultValue: "",
    onChange: (next) => {
      const parsed = RunnerKindSchema.safeParse(next);
      onSelect(parsed.success ? parsed.data : undefined);
    },
    options: RUNNER_OPTIONS,
  };
}

export function buildTestClassFilter(
  current: TestClass | undefined,
  onSelect: (testClass: TestClass | undefined) => void,
): DataTableFilter {
  return {
    key: "testClass",
    label: "Class",
    value: current ?? "",
    defaultValue: "",
    onChange: (next) => {
      const parsed = TestClassSchema.safeParse(next);
      onSelect(parsed.success ? parsed.data : undefined);
    },
    options: TEST_CLASS_OPTIONS,
  };
}

export function buildTriggerFilter(
  current: TriggerKind | undefined,
  onSelect: (trigger: TriggerKind | undefined) => void,
): DataTableFilter {
  return {
    key: "trigger",
    label: "Trigger",
    value: current ?? "",
    defaultValue: "",
    onChange: (next) => {
      const parsed = TriggerKindSchema.safeParse(next);
      onSelect(parsed.success ? parsed.data : undefined);
    },
    options: TRIGGER_OPTIONS,
  };
}
