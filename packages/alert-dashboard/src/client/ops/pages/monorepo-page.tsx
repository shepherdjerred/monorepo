import {
  DataTable,
  type DataTableColumn,
  FigureStrip,
  Meter,
  Section as SectionBlock,
  State,
  StatusGlyph,
  Chip,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type {
  MonorepoAudit,
  MonorepoExpensiveTask,
  MonorepoFacet,
  MonorepoPackage,
} from "@shepherdjerred/ops-model/facets.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { facetQuery, isSnapshotUnavailable } from "#client/ops/ops-api.ts";
import { PageHeading, RangePicker, ServiceLink } from "#client/ops/ops-ui.tsx";
import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";
import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";
import { formatValue, unitFormatter } from "#shared/ops-format";
import type { SeriesRange } from "#shared/ops-schema";
import "#styles/engineering.css";
import { Identifier } from "#client/visuals/identifier.tsx";
import { MonorepoCodeReviewSection } from "./monorepo-code-review-section.tsx";

function hitRatioSeverity(ratio: number | null): Severity {
  if (ratio === null || !Number.isFinite(ratio)) {
    return "unknown";
  }
  if (ratio >= 0.8) {
    return "ok";
  }
  return ratio >= 0.6 ? "warning" : "error";
}

function InlineHitRatio({
  ratio,
}: {
  readonly ratio: number;
}): React.JSX.Element {
  const clamped = Math.min(Math.max(ratio, 0), 1);
  const pct = Math.round(clamped * 100);
  return (
    <span className="eng-inline-ratio">
      <span className="eng-inline-track" aria-hidden="true">
        <span
          className="eng-inline-fill"
          style={{ width: `${String(pct)}%` }}
        />
      </span>
      <span>{`${String(pct)}%`}</span>
    </span>
  );
}

export function buildExpensiveTaskColumns(options?: {
  readonly compact?: boolean;
}): readonly DataTableColumn<MonorepoExpensiveTask>[] {
  const compact = options?.compact === true;
  return [
    {
      key: "taskId",
      header: "Task",
      sortValue: (row) => row.taskId,
      render: (row) =>
        compact ? (
          <code className="eng-pkg-name">
            <Identifier value={row.taskId} />
          </code>
        ) : (
          <div className="eng-pkg-cell">
            <span className="eng-pkg-name">
              <Identifier value={row.taskId} />
            </span>
            <span className="eng-pkg-sub">
              <span>
                <Identifier value={row.packageName} />
              </span>
              <Chip>{row.task}</Chip>
            </span>
          </div>
        ),
    },
    {
      key: "hits",
      header: "Hits",
      align: "right",
      sortValue: (row) => row.hits,
      render: (row) => formatValue(row.hits, "count"),
    },
    {
      key: "misses",
      header: "Misses",
      align: "right",
      sortValue: (row) => row.misses,
      render: (row) => formatValue(row.misses, "count"),
    },
    {
      key: "hitRatio",
      header: "Hit ratio",
      align: "right",
      sortValue: (row) => row.hitRatio,
      ...(compact
        ? {}
        : {
            exportValue: (row: MonorepoExpensiveTask) =>
              Math.round(row.hitRatio * 100),
          }),
      render: (row) =>
        compact ? (
          formatValue(row.hitRatio, "ratio")
        ) : (
          <InlineHitRatio ratio={row.hitRatio} />
        ),
    },
    {
      key: "medianMissMs",
      header: "Median miss",
      align: "right",
      sortValue: (row) => row.medianMissMs,
      render: (row) => formatValue(row.medianMissMs, "ms"),
    },
    {
      key: "totalMissMinutes",
      header: "Total miss time",
      align: "right",
      sortValue: (row) => row.totalMissMinutes,
      render: (row) => `${row.totalMissMinutes.toFixed(1)} min`,
    },
  ];
}

const EXPENSIVE_TASK_COLUMNS = buildExpensiveTaskColumns();

const PACKAGE_COLUMNS: readonly DataTableColumn<MonorepoPackage>[] = [
  {
    key: "name",
    header: "Package",
    sortValue: (pkg) => pkg.name,
    render: (pkg) => (
      <div className="eng-pkg-cell">
        <span className="eng-pkg-name">
          <Identifier value={pkg.name} />
        </span>
        <span className="eng-pkg-sub">
          <code>
            <Identifier value={pkg.path} />
          </code>
        </span>
      </div>
    ),
  },
  {
    key: "category",
    header: "Category",
    sortValue: (pkg) => pkg.category,
    render: (pkg) => <Chip>{pkg.category}</Chip>,
  },
  {
    key: "serviceId",
    header: "Hosted service",
    sortValue: (pkg) => pkg.serviceId,
    render: (pkg) =>
      pkg.serviceId === null ? (
        <span className="muted">—</span>
      ) : (
        <ServiceLink id={pkg.serviceId} />
      ),
  },
  {
    key: "extended",
    header: "Extended tier",
    sortValue: (pkg) => (pkg.hasExtendedTests ? 1 : 0),
    exportValue: (pkg) => pkg.hasExtendedTests,
    render: (pkg) =>
      pkg.hasExtendedTests ? (
        <Chip severity="info">
          <span aria-hidden="true">✓</span>Extended
        </Chip>
      ) : (
        <span className="muted">—</span>
      ),
  },
  {
    key: "cacheHitRatio",
    header: "Cache hit %",
    align: "right",
    sortValue: (pkg) => pkg.cacheHitRatio,
    render: (pkg) => formatValue(pkg.cacheHitRatio, "ratio"),
  },
  {
    key: "medianDurationMs",
    header: "Median task",
    align: "right",
    sortValue: (pkg) => pkg.medianDurationMs,
    render: (pkg) => formatValue(pkg.medianDurationMs, "ms"),
  },
  {
    key: "openPrCount",
    header: "Open PRs",
    align: "right",
    sortValue: (pkg) => pkg.openPrCount,
    render: (pkg) => formatValue(pkg.openPrCount, "count"),
  },
  {
    key: "renovatePendingCount",
    header: "Pending Renovate",
    align: "right",
    sortValue: (pkg) => pkg.renovatePendingCount,
    render: (pkg) => formatValue(pkg.renovatePendingCount, "count"),
  },
  {
    key: "bugsinkOpenCount",
    header: "Bugsink open",
    align: "right",
    sortValue: (pkg) => pkg.bugsinkOpenCount,
    render: (pkg) =>
      pkg.bugsinkOpenCount > 0 ? (
        <Chip severity="warning">
          <span aria-hidden="true">!</span>
          {String(pkg.bugsinkOpenCount)}
        </Chip>
      ) : (
        "0"
      ),
  },
  {
    key: "flagCount",
    header: "Flags",
    align: "right",
    sortValue: (pkg) => pkg.flagCount,
    render: (pkg) => formatValue(pkg.flagCount, "count"),
  },
];

function AuditsStrip({
  audits,
}: {
  readonly audits: readonly MonorepoAudit[];
}): React.JSX.Element {
  return (
    <SectionBlock title="Monorepo audits">
      {audits.length === 0 ? (
        <p className="visual-empty">No monorepo audit runs recorded yet.</p>
      ) : (
        <div className="eng-audits-grid">
          {audits.map((audit) => (
            <article key={audit.id} className="eng-audit-card">
              <div className="eng-audit-head">
                <span className="eng-audit-title">{audit.label}</span>
                <StatusGlyph severity={audit.status} />
              </div>
              <div className="eng-audit-meta">
                <Chip>
                  <code className="ui-mono">{audit.id}</code>
                </Chip>
                <span>
                  {audit.lastRunAt === null
                    ? "Never run"
                    : `Ran ${age(audit.lastRunAt)}`}
                </span>
              </div>
              {audit.detail === undefined ? null : (
                <p className="eng-audit-detail">{audit.detail}</p>
              )}
            </article>
          ))}
        </div>
      )}
    </SectionBlock>
  );
}

function MonorepoBody({
  monorepo,
  range,
  onRangeChange,
}: {
  readonly monorepo: MonorepoFacet;
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
}): React.JSX.Element {
  const [categoryFilter, setCategoryFilter] = useState("all");

  const categoryOptions = useMemo(() => {
    const counts = new Map<string, number>();
    for (const pkg of monorepo.packages) {
      counts.set(pkg.category, (counts.get(pkg.category) ?? 0) + 1);
    }
    const entries = [...counts.entries()].sort((left, right) =>
      left[0].localeCompare(right[0]),
    );
    return [
      { value: "all", label: "All", count: monorepo.packages.length },
      ...entries.map(([category, count]) => ({
        value: category,
        label: category,
        count,
      })),
    ];
  }, [monorepo.packages]);

  const filteredPackages = useMemo(
    () =>
      categoryFilter === "all"
        ? monorepo.packages
        : monorepo.packages.filter((pkg) => pkg.category === categoryFilter),
    [categoryFilter, monorepo.packages],
  );

  return (
    <>
      <div className="eng-meters-grid">
        <div className="eng-meter-card">
          <Meter
            block
            label="7d Turbo cache hit ratio"
            value={monorepo.turboHitRatio7d}
            max={1}
            format={unitFormatter("ratio")}
            severity={hitRatioSeverity(monorepo.turboHitRatio7d)}
            detail={`Across ${String(monorepo.verifyRunsAnalyzed)} verify runs analyzed`}
          />
        </div>
        <FigureStrip
          layout="wrap"
          label="Monorepo build figures"
          figures={[
            {
              label: "Workspace packages",
              value: formatValue(monorepo.packageCount, "count"),
              hint: "Isolated Bun workspace",
            },
            {
              label: "Saved CI hours (7d)",
              value: formatValue(monorepo.turboSavedHours7d, "hours"),
              hint: "Remote Turborepo cache",
            },
            {
              label: "Verify runs analyzed",
              value: formatValue(monorepo.verifyRunsAnalyzed, "count"),
              hint: "7-day CI sample window",
            },
            {
              label: "Catalog pins",
              value: formatValue(monorepo.catalogPinsCount, "count"),
              hint: "Shared version catalog",
            },
          ]}
        />
      </div>

      <SectionBlock
        title="Build & cache performance"
        actions={<RangePicker value={range} onChange={onRangeChange} />}
      >
        <div className="chart-grid">
          <SeriesChart
            preset="turbo-hit-ratio"
            range={range}
            title="Turbo cache hit ratio (7d)"
            syncKey="monorepo"
          />
          <SeriesChart
            preset="turbo-network-bps"
            range={range}
            mode="stacked-area"
            title="Turbo cache hit download vs miss upload"
            syncKey="monorepo"
          />
          <SeriesChart
            preset="woodpecker-pipelines"
            range={range}
            mode="bar"
            title="CI pipeline outcomes"
            syncKey="monorepo"
          />
          <SeriesChart
            preset="kueue-cpu-quota"
            range={range}
            title="Kueue CI CPU usage"
            syncKey="monorepo"
          />
        </div>
      </SectionBlock>

      <AuditsStrip audits={monorepo.audits} />

      {monorepo.codeReview === undefined ? null : (
        <MonorepoCodeReviewSection
          codeReview={monorepo.codeReview}
          range={range}
        />
      )}

      <SectionBlock title="Expensive & cache-missing tasks">
        <DataTable
          caption="Expensive and cache-missing Turborepo tasks"
          hideCaption
          rows={monorepo.expensiveTasks}
          rowKey={(row) => row.taskId}
          columns={EXPENSIVE_TASK_COLUMNS}
          defaultSort={{ key: "totalMissMinutes", direction: "descending" }}
          initialCap={15}
          searchPlaceholder="Search task or package…"
          searchText={(row) => `${row.taskId} ${row.packageName} ${row.task}`}
          exportFilename="monorepo-expensive-tasks"
          emptyMessage="No expensive cache misses recorded."
        />
      </SectionBlock>

      <SectionBlock title="Workspace package directory">
        <DataTable
          caption="Monorepo workspace packages"
          hideCaption
          rows={filteredPackages}
          rowKey={(pkg) => pkg.name}
          columns={PACKAGE_COLUMNS}
          defaultSort={{ key: "name", direction: "ascending" }}
          initialCap={25}
          searchPlaceholder="Search package name or path…"
          searchText={(pkg) =>
            `${pkg.name} ${pkg.path} ${pkg.category} ${pkg.serviceId ?? ""}`
          }
          filters={[
            {
              key: "category",
              label: "Package category",
              value: categoryFilter,
              onChange: setCategoryFilter,
              options: categoryOptions,
            },
          ]}
          exportFilename="monorepo-packages"
          emptyMessage="No workspace packages found."
        />
      </SectionBlock>
    </>
  );
}

export function MonorepoPage(): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const facet = Loaded.fromQuery(useQuery(facetQuery("monorepo")));

  return (
    <main className="eng-page">
      <title>Monorepo · Hub</title>
      <PageHeading title="Monorepo" meta="Workspace & Turborepo" />
      <LoadingBlock
        values={{ facet }}
        fallback={<State kind="loading">Loading Monorepo…</State>}
        renderError={(errors) =>
          isSnapshotUnavailable(errors[0].error) ? (
            <State kind="empty">No Monorepo facet has been ingested yet.</State>
          ) : (
            <State kind="error">Monorepo explorer data is unavailable.</State>
          )
        }
      >
        {({ facet: envelope }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            {envelope.data === null ? (
              <State kind="empty">
                No Monorepo workspace telemetry snapshot is stored yet.
              </State>
            ) : (
              <MonorepoBody
                monorepo={envelope.data}
                range={range}
                onRangeChange={setRange}
              />
            )}
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
