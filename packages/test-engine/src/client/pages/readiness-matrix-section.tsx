import { useState } from "react";
import { Link } from "@tanstack/react-router";
import {
  Button,
  Chip,
  DataTable,
  RelativeTime,
  Section,
  State,
  StatusGlyph,
  formatCount,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import type { Loaded } from "@shepherdjerred/loaded";
import {
  LoadedRegion,
  TEST_CLASS_LABELS,
  TRIGGER_LABELS,
  TRIGGER_SHORT_LABELS,
  formatMs,
  formatPct,
  matrixCellSeverity,
} from "@shepherdjerred/test-engine/client/ui-helpers.tsx";
import {
  TestClassSchema,
  type ReadinessMatrixCell,
  type ReadinessMatrixClass,
  type ReadinessMatrixRow,
  type TriggerKind,
  type WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

const MATRIX_TRIGGERS: readonly TriggerKind[] = [
  "pr",
  "main",
  "nightly",
  "local",
];

type SelectedMatrixSlot = {
  readonly testClass: ReadinessMatrixClass;
  readonly trigger: TriggerKind;
};

function matrixCellLabel(cell: ReadinessMatrixCell): string {
  if (cell.status === "scheduled" && cell.runCount === 0) return "Scheduled";
  return cell.passRate === null ? cell.status : formatPct(cell.passRate);
}

function matrixCellSubtext(cell: ReadinessMatrixCell): string {
  if (cell.runCount === 0) return "Awaiting run";
  const runsText = `${String(cell.runCount)} run${cell.runCount === 1 ? "" : "s"}`;
  return cell.latestLineCoveragePct === null
    ? runsText
    : `${runsText} · ${formatPct(cell.latestLineCoveragePct)}`;
}

function MatrixCellContent({
  cell,
  selected,
  onSelect,
}: {
  readonly cell: ReadinessMatrixCell;
  readonly selected: boolean;
  readonly onSelect: () => void;
}): React.JSX.Element {
  if (cell.status === "unscheduled" && cell.runCount === 0) {
    return <span className="te-subtle">—</span>;
  }

  return (
    <button
      type="button"
      className="te-matrix-trigger"
      data-selected={selected}
      aria-pressed={selected}
      onClick={onSelect}
    >
      <StatusGlyph
        severity={matrixCellSeverity(cell.status)}
        label={<span className="te-mono">{matrixCellLabel(cell)}</span>}
      />
      <span className="te-subtle">
        {matrixCellSubtext(cell)}
        {cell.latestStartedAt === null ? null : (
          <>
            {" · "}
            <RelativeTime value={cell.latestStartedAt} />
          </>
        )}
      </span>
    </button>
  );
}

function MatrixDrilldown({
  cell,
  windowDays,
  onClose,
}: {
  readonly cell: ReadinessMatrixCell;
  readonly windowDays: WindowDays;
  readonly onClose: () => void;
}): React.JSX.Element {
  const parsedClass = TestClassSchema.safeParse(cell.testClass);
  const testClass = parsedClass.success ? parsedClass.data : undefined;

  return (
    <div
      className="te-drilldown-strip"
      role="region"
      aria-label="Matrix cell detail"
    >
      <div className="te-drilldown-head">
        <div className="te-inline-wrap">
          <span className="te-case-name">
            {TEST_CLASS_LABELS[cell.testClass]} · {TRIGGER_LABELS[cell.trigger]}
          </span>
          <Chip severity={matrixCellSeverity(cell.status)}>{cell.status}</Chip>
          {cell.latestWorkflow === null ? null : (
            <Chip>{cell.latestWorkflow}</Chip>
          )}
        </div>
        <div className="te-inline-wrap">
          {testClass === undefined ? (
            <Link
              to="/evals"
              search={{ window: windowDays }}
              className="te-link"
            >
              Open eval suites
            </Link>
          ) : (
            <Link
              to="/runs"
              search={{ testClass, trigger: cell.trigger }}
              className="te-link"
            >
              Open filtered runs
            </Link>
          )}
          <Button onClick={onClose}>Dismiss</Button>
        </div>
      </div>
      <div className="te-inline-wrap te-subtle">
        <span>
          Runs: <strong className="te-mono">{cell.runCount}</strong> (
          {cell.passedCount} passed · {cell.flakyCount} flaky ·{" "}
          {cell.failedCount} failed)
        </span>
        {cell.latestCaseCount > 0 ? (
          <span>
            Latest cases:{" "}
            <strong className="te-mono">
              {formatCount(cell.latestCaseCount)}
            </strong>
          </span>
        ) : null}
        {cell.latestDurationMs === null ? null : (
          <span>
            Duration:{" "}
            <strong className="te-mono">
              {formatMs(cell.latestDurationMs)}
            </strong>
          </span>
        )}
        {testClass !== undefined && cell.latestRunId !== null ? (
          <Link
            to="/runs/$runId"
            params={{ runId: cell.latestRunId }}
            className="te-link te-mono"
          >
            Latest run #{cell.latestPipelineNumber ?? "—"}
          </Link>
        ) : null}
      </div>
    </div>
  );
}

function ReadinessMatrixBody({
  matrix,
  windowDays,
}: {
  readonly matrix: Loaded<readonly ReadinessMatrixRow[]>;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  const [selected, setSelected] = useState<SelectedMatrixSlot | null>(null);

  return (
    <LoadedRegion
      value={matrix}
      loading="Loading readiness matrix…"
      errorLabel="readiness matrix"
    >
      {(rows) => {
        if (rows.length === 0) {
          return (
            <State kind="empty">
              No test runs recorded in the last {String(windowDays)} days.
            </State>
          );
        }

        const selectedCell =
          selected === null
            ? undefined
            : rows.find((row) => row.testClass === selected.testClass)?.cells[
                selected.trigger
              ];

        const columns: readonly DataTableColumn<ReadinessMatrixRow>[] = [
          {
            key: "testClass",
            header: "Test class",
            render: (row) => (
              <span className="te-case-name">
                {TEST_CLASS_LABELS[row.testClass]}
              </span>
            ),
          },
          ...MATRIX_TRIGGERS.map(
            (trigger): DataTableColumn<ReadinessMatrixRow> => ({
              key: trigger,
              header:
                trigger === "nightly"
                  ? "Nightly (02:00 PT)"
                  : TRIGGER_SHORT_LABELS[trigger],
              render: (row) => {
                const cell = row.cells[trigger];
                const isSelected =
                  selected?.testClass === row.testClass &&
                  selected.trigger === trigger;
                return (
                  <MatrixCellContent
                    cell={cell}
                    selected={isSelected}
                    onSelect={() => {
                      setSelected((prev) =>
                        prev?.testClass === row.testClass &&
                        prev.trigger === trigger
                          ? null
                          : { testClass: row.testClass, trigger },
                      );
                    }}
                  />
                );
              },
            }),
          ),
        ];

        return (
          <>
            <DataTable
              caption="Readiness matrix across test classes and triggers"
              hideCaption
              rows={rows}
              rowKey={(row) => row.testClass}
              columns={columns}
              keyboardNavigation
              exportFilename="test-engine-readiness-matrix"
            />
            {selectedCell === undefined ? null : (
              <MatrixDrilldown
                cell={selectedCell}
                windowDays={windowDays}
                onClose={() => {
                  setSelected(null);
                }}
              />
            )}
          </>
        );
      }}
    </LoadedRegion>
  );
}

export function ReadinessMatrixSection({
  matrix,
  windowDays,
}: {
  readonly matrix: Loaded<readonly ReadinessMatrixRow[]>;
  readonly windowDays: WindowDays;
}): React.JSX.Element {
  return (
    <Section
      title="Readiness matrix"
      count="7 classes × 4 triggers"
      actions={
        <Link
          to="/workspaces"
          search={{ window: windowDays }}
          className="te-link"
        >
          Workspace health
        </Link>
      }
    >
      <ReadinessMatrixBody matrix={matrix} windowDays={windowDays} />
    </Section>
  );
}
