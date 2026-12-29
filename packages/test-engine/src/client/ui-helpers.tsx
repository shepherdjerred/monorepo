import type { ReactNode } from "react";
import {
  State,
  Tabs,
  formatDuration,
  type Severity,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import type {
  CoverageScope,
  EvalCadence,
  EvalStatus,
  ReadinessMatrixCell,
  ReadinessMatrixClass,
  TriggerKind,
  WindowDays,
} from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

/**
 * Renders a `@shepherdjerred/loaded` boundary with consistent loading, error,
 * and degraded refresh notices.
 */
export function LoadedRegion<T>({
  value,
  loading,
  errorLabel,
  children,
}: {
  readonly value: Loaded<T>;
  readonly loading: string;
  readonly errorLabel: string;
  readonly children: (data: T) => ReactNode;
}): React.JSX.Element {
  return Loaded.match(value, {
    loading: () => <State kind="loading">{loading}</State>,
    error: (errors) => (
      <State kind="error">
        Failed to load {errorLabel}: {Loaded.messageOf(errors[0].error)}
      </State>
    ),
    available: (data, meta) => (
      <>
        {meta.errors[0] === undefined ? null : (
          <State kind="error">
            Failed to load {errorLabel}:{" "}
            {Loaded.messageOf(meta.errors[0].error)}. Showing the last loaded
            results.
          </State>
        )}
        {children(data)}
      </>
    ),
  });
}

/**
 * What a table without rows says for its query's state. The table stays
 * mounted in every state, so its filters never disappear.
 */
export function emptyTableMessage(
  value: Loaded<unknown>,
  noun: string,
  empty: string,
): string {
  if (value.status === "loading") return `Loading ${noun}…`;
  return value.status === "error" ? `Could not load ${noun}.` : empty;
}

/**
 * Notices above a query-backed table: a failed request as an alert, and the
 * loading and empty messages in a visually hidden live region, because a
 * changed table cell is not announced. The region stays mounted so its text
 * changes are read out; the table's toolbar announces the row count itself.
 */
export function TableQueryNotices({
  value,
  noun,
  empty,
  rowCount,
}: {
  readonly value: Loaded<unknown>;
  readonly noun: string;
  readonly empty: string;
  readonly rowCount: number;
}): React.JSX.Element {
  const firstError =
    value.status === "error" || value.status === "degraded"
      ? value.errors[0]
      : undefined;

  return (
    <>
      <span className="ui-sr-only" role="status">
        {value.status === "error" || rowCount > 0
          ? ""
          : emptyTableMessage(value, noun, empty)}
      </span>
      {firstError === undefined ? null : (
        <State kind="error">
          Failed to load {noun}: {Loaded.messageOf(firstError.error)}
          {value.status === "degraded"
            ? ". Showing the last loaded results."
            : ""}
        </State>
      )}
    </>
  );
}

export const WINDOW_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "7", label: "7d" },
  { value: "14", label: "14d" },
  { value: "30", label: "30d" },
];

export const TEST_CLASS_LABELS: Readonly<Record<ReadinessMatrixClass, string>> =
  {
    unit: "Unit",
    integration: "Integration",
    browser: "Browser",
    e2e: "E2E",
    smoke: "Smoke",
    "design-audit": "Design audit",
    evals: "Evals",
  };

export const TEST_CLASS_PIPS: Readonly<Record<ReadinessMatrixClass, string>> = {
  unit: "U",
  integration: "I",
  browser: "B",
  e2e: "E",
  smoke: "S",
  "design-audit": "D",
  evals: "V",
};

export const TRIGGER_LABELS: Readonly<Record<TriggerKind, string>> = {
  pr: "Pull request",
  main: "Main",
  nightly: "Nightly",
  local: "Local",
};

export const TRIGGER_SHORT_LABELS: Readonly<Record<TriggerKind, string>> = {
  pr: "PR",
  main: "main",
  nightly: "Nightly",
  local: "Local",
};

export const COVERAGE_SCOPE_LABELS: Readonly<Record<CoverageScope, string>> = {
  unit: "Unit",
  browser: "Browser",
  extended: "Extended",
};

export const EVAL_CADENCE_LABELS: Readonly<Record<EvalCadence, string>> = {
  scheduled: "Scheduled",
  manual: "Manual",
};

export function parseWindowDays(raw: string): WindowDays {
  if (raw === "7") return 7;
  if (raw === "30") return 30;
  return 14;
}

export function WindowTabs({
  value,
  onChange,
}: {
  readonly value: WindowDays;
  readonly onChange: (next: WindowDays) => void;
}): React.JSX.Element {
  return (
    <Tabs
      label="Time window"
      value={String(value)}
      onChange={(next) => {
        onChange(parseWindowDays(next));
      }}
      options={WINDOW_OPTIONS}
    />
  );
}

export function statusSeverity(status: string): Severity {
  switch (status) {
    case "passed":
      return "ok";
    case "flaky":
    case "degraded":
      return "warning";
    case "failed":
      return "error";
    case "scheduled":
      return "info";
    default:
      return "unknown";
  }
}

export function evalStatusSeverity(status: EvalStatus): Severity {
  return statusSeverity(status);
}

export function matrixCellSeverity(
  status: ReadinessMatrixCell["status"],
): Severity {
  return statusSeverity(status);
}

export function passRateSeverity(rate: number | null): Severity {
  if (rate === null) return "unknown";
  if (rate >= 95) return "ok";
  if (rate >= 80) return "warning";
  return "error";
}

export function flakeSeverity(ratePct: number): Severity {
  if (ratePct >= 25) return "error";
  if (ratePct >= 5) return "warning";
  return "ok";
}

export function coverageSeverity(pct: number | null): Severity {
  if (pct === null) return "unknown";
  if (pct >= 80) return "ok";
  if (pct >= 60) return "warning";
  return "error";
}

export function triggerSeverity(trigger: TriggerKind): Severity {
  switch (trigger) {
    case "main":
      return "ok";
    case "nightly":
      return "info";
    case "pr":
    case "local":
      return "unknown";
  }
}

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function formatPct(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

export function formatDeltaPct(value: number | null): string | undefined {
  if (value === null) return undefined;
  const sign = value > 0 ? "+" : "";
  return `${sign}${value.toFixed(1)}pp vs prior`;
}

export function formatMs(value: number | null): string {
  return value === null ? "—" : formatDuration(value);
}

export function formatEvalMetric(
  value: number,
  unit: string | null | undefined,
): string {
  if (unit === "ratio") {
    return `${(value * 100).toFixed(1)}%`;
  }
  if (unit === "pct" || unit === "%") {
    return `${value.toFixed(1)}%`;
  }
  if (unit === "ms") {
    return formatDuration(value);
  }
  if (unit === "count" || Number.isInteger(value)) {
    return String(value);
  }
  return value.toFixed(3);
}
