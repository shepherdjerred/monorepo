import {
  Tabs,
  formatDuration,
  type Severity,
} from "@shepherdjerred/console-ui";
import type { WindowDays } from "@shepherdjerred/test-engine/shared/ingest-schema.ts";

export const WINDOW_OPTIONS: readonly {
  readonly value: string;
  readonly label: string;
}[] = [
  { value: "7", label: "7d" },
  { value: "14", label: "14d" },
  { value: "30", label: "30d" },
];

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
      return "warning";
    case "failed":
      return "error";
    default:
      return "unknown";
  }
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

export function shortSha(sha: string): string {
  return sha.slice(0, 7);
}

export function formatPct(value: number | null): string {
  return value === null ? "—" : `${value.toFixed(1)}%`;
}

export function formatMs(value: number | null): string {
  return value === null ? "—" : formatDuration(value);
}
