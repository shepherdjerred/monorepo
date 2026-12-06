import {
  type DataTableColumn,
  StatusGlyph,
  Chip,
} from "@shepherdjerred/console-ui";
import type {
  MonorepoCodeReview,
  MonorepoCodeReviewProvider,
} from "@shepherdjerred/ops-model/facets.ts";

import { Identifier } from "#client/visuals/identifier.tsx";
import { toneProps } from "#client/visuals/pill.ts";
import { formatValue } from "#shared/ops-format";

function poolStatusSeverity(
  status: MonorepoCodeReviewProvider["status"],
): "ok" | "warning" | "info" {
  switch (status) {
    case "ready":
      return "ok";
    case "cooldown":
    case "disabled":
    case "unknown":
      return "warning";
    case "standby":
      return "info";
  }
}

function poolStatusLabel(row: MonorepoCodeReviewProvider): string {
  switch (row.status) {
    case "ready":
      return "Ready";
    case "cooldown": {
      const hhmm =
        row.cooldownUntil === null ? null : row.cooldownUntil.slice(11, 16);
      return hhmm === null || hhmm === ""
        ? "Cooldown"
        : `Cooldown · ${hhmm} UTC`;
    }
    case "standby":
      return "Standby";
    case "disabled":
      return "Disabled";
    case "unknown":
      return "Unknown";
  }
}

function sortOrderForProvider(row: MonorepoCodeReviewProvider): number {
  if (row.configuredWeight > 0) {
    return 0;
  }
  return row.assignments7d > 0 ? 1 : 2;
}

function formatAttemptBreakdown(row: MonorepoCodeReviewProvider): string {
  const total =
    row.completed7d + row.timedOut7d + row.usageLimited7d + row.skipped7d;
  if (total === 0) {
    return "—";
  }
  const parts = [`${String(row.completed7d)} ok`];
  if (row.timedOut7d > 0) {
    parts.push(`${String(row.timedOut7d)} timeout`);
  }
  if (row.usageLimited7d > 0) {
    parts.push(`${String(row.usageLimited7d)} limited`);
  }
  if (row.skipped7d > 0) {
    parts.push(`${String(row.skipped7d)} skip`);
  }
  return parts.join(" · ");
}

function attemptTotal(row: MonorepoCodeReviewProvider): number {
  return row.completed7d + row.timedOut7d + row.usageLimited7d + row.skipped7d;
}

function completedShare(row: MonorepoCodeReviewProvider): string {
  const total = attemptTotal(row);
  return total === 0
    ? "—"
    : `${String(Math.round((row.completed7d / total) * 100))}%`;
}

function actualShare(
  row: MonorepoCodeReviewProvider,
  totalAssignments7d: number,
): string {
  return totalAssignments7d <= 0
    ? "—"
    : `${String(Math.round((row.assignments7d / totalAssignments7d) * 100))}%`;
}

function targetShare(row: MonorepoCodeReviewProvider): string {
  return row.targetShareRatio === null
    ? "standby"
    : `${String(Math.round(row.targetShareRatio * 100))}%`;
}

export function buildProviderColumns(
  totalAssignments7d: number,
): readonly DataTableColumn<MonorepoCodeReviewProvider>[] {
  return [
    {
      key: "provider",
      header: "Provider",
      sortValue: (row) => row.displayName,
      render: (row) => (
        <div className="eng-pkg-cell">
          <span className="eng-pkg-name">{row.displayName}</span>
          <span className="eng-pkg-sub">
            <code>
              <Identifier value={row.id} />
            </code>
            <Chip severity={row.tier === "free" ? "ok" : "info"}>
              {row.tier === "free" ? "$0 free" : "Paid exception"}
            </Chip>
          </span>
        </div>
      ),
    },
    {
      key: "status",
      header: "Pool status",
      sortValue: (row) => `${String(sortOrderForProvider(row))}:${row.status}`,
      render: (row) => {
        const sev = poolStatusSeverity(row.status);
        return (
          <Chip {...toneProps(sev)}>
            <StatusGlyph severity={sev} />
            {poolStatusLabel(row)}
          </Chip>
        );
      },
    },
    {
      key: "configuredWeight",
      header: "Weight & target",
      align: "right",
      sortValue: (row) => row.configuredWeight,
      exportValue: (row) => row.configuredWeight,
      render: (row) => (
        <div className="eng-pkg-cell">
          <span>{`${String(row.configuredWeight)} (${targetShare(row)})`}</span>
          <span className="eng-pkg-sub">
            {`score ${String(row.currentSmoothWeight)}`}
          </span>
        </div>
      ),
    },
    {
      key: "assignments7d",
      header: "Assignments (7d)",
      align: "right",
      sortValue: (row) => row.assignments7d,
      exportValue: (row) => row.assignments7d,
      render: (row) => {
        if (row.assignments7d === 0 || totalAssignments7d <= 0) {
          return formatValue(row.assignments7d, "count");
        }
        const pct = Math.round((row.assignments7d / totalAssignments7d) * 100);
        return `${formatValue(row.assignments7d, "count")} (${String(pct)}%)`;
      },
    },
    {
      key: "outcomes7d",
      header: "Attempt outcomes (7d)",
      sortValue: (row) => row.completed7d,
      exportValue: (row) => formatAttemptBreakdown(row),
      render: (row) => (
        <span className="eng-code-review-breakdown">
          {formatAttemptBreakdown(row)}
        </span>
      ),
    },
    {
      key: "completedShare",
      header: "Completed",
      align: "right",
      sortValue: (row) => {
        const total = attemptTotal(row);
        return total === 0 ? -1 : row.completed7d / total;
      },
      exportValue: (row) => completedShare(row),
      render: (row) => completedShare(row),
    },
    {
      key: "cooldowns7d",
      header: "Cooldowns (7d)",
      align: "right",
      sortValue: (row) => row.cooldowns7d,
      render: (row) => formatValue(row.cooldowns7d, "count"),
    },
  ];
}

export function ProviderDetail({
  row,
  totalAssignments7d,
}: {
  readonly row: MonorepoCodeReviewProvider;
  readonly totalAssignments7d: number;
}): React.JSX.Element {
  return (
    <dl className="eng-code-review-detail">
      <div>
        <dt className="eng-code-review-term">Provider id</dt>
        <dd className="eng-code-review-def">
          <code>
            <Identifier value={row.id} />
          </code>
        </dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Tier</dt>
        <dd className="eng-code-review-def">
          {row.tier === "free" ? "$0 free" : "Paid exception"}
        </dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Configured weight</dt>
        <dd className="eng-code-review-def">{String(row.configuredWeight)}</dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Target share</dt>
        <dd className="eng-code-review-def">{targetShare(row)}</dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Actual share (7d)</dt>
        <dd className="eng-code-review-def">
          {actualShare(row, totalAssignments7d)}
        </dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Smooth weight score</dt>
        <dd className="eng-code-review-def">
          {String(row.currentSmoothWeight)}
        </dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Cooldown until</dt>
        <dd className="eng-code-review-def">{row.cooldownUntil ?? "—"}</dd>
      </div>
      <div>
        <dt className="eng-code-review-term">Attempts (7d)</dt>
        <dd className="eng-code-review-def">
          {`${String(row.completed7d)} completed · ${String(row.timedOut7d)} timeout · ${String(row.usageLimited7d)} usage-limited · ${String(row.skipped7d)} skipped`}
        </dd>
      </div>
    </dl>
  );
}

export function sortedProvidersFor(
  codeReview: MonorepoCodeReview,
): readonly MonorepoCodeReviewProvider[] {
  return [...codeReview.providers].sort((left, right) => {
    const orderDiff = sortOrderForProvider(left) - sortOrderForProvider(right);
    if (orderDiff !== 0) {
      return orderDiff;
    }
    return right.configuredWeight === left.configuredWeight
      ? right.assignments7d - left.assignments7d
      : right.configuredWeight - left.configuredWeight;
  });
}

export function totalAssignmentsFor(codeReview: MonorepoCodeReview): number {
  return codeReview.providers.reduce((sum, row) => sum + row.assignments7d, 0);
}
