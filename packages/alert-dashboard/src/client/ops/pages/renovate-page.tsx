import {
  Button,
  DataTable,
  Section as SectionBlock,
  StackedMeter,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import { useQuery } from "@tanstack/react-query";
import { useRouteSearch } from "@shepherdjerred/console-client";
import { useMemo } from "react";

import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";
import { renovateSearch } from "#client/routes/search.ts";
import {
  facetQuery,
  isSnapshotUnavailable,
  renovateViewQuery,
} from "#client/ops/ops-api.ts";
import { PageHeading, RangePicker } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import type { SeriesRange } from "#shared/ops-schema";
import "#styles/engineering.css";

import {
  DEPRECATION_COLUMNS,
  MERGED_COLUMNS,
  TYPE_SEVERITY,
  UPDATE_TYPES,
} from "./renovate-helpers.tsx";
import {
  QueueActions,
  QueueTabs,
} from "./renovate-queue/renovate-queue-header.tsx";
import { RenovateQueueBody } from "./renovate-queue/renovate-queue.tsx";
import { RenovateRanking } from "./renovate-ranking.tsx";
import {
  useRenovateQueue,
  type RenovateQueue,
} from "./renovate-queue/use-renovate-queue.ts";

function ScanPolicy({
  renovate,
}: {
  readonly renovate: RenovateFacet;
}): React.JSX.Element | null {
  const snapshot = renovate.ranking?.snapshot;
  const deprecations = snapshot?.deprecations ?? renovate.deprecations;
  const exclusions = snapshot?.exclusions ?? [];
  if (deprecations.length + exclusions.length === 0) return null;
  return (
    <details className="eng-renovate-disclosure">
      <summary className="eng-renovate-summary">
        Excluded and deprecated dependencies (
        {deprecations.length + exclusions.length})
      </summary>
      {exclusions.length === 0 ? null : (
        <section
          aria-label="Repository exclusions"
          className="eng-renovate-policy"
        >
          <h3>Repository exclusions</h3>
          <ul>
            {exclusions.map((exclusion) => (
              <li key={JSON.stringify(exclusion)}>
                <strong>{exclusion.packageName}</strong>
                {" · "}
                <code>{exclusion.filePath}</code>
                <p>{exclusion.reason}</p>
              </li>
            ))}
          </ul>
        </section>
      )}
      {deprecations.length === 0 ? null : (
        <DataTable
          caption="Deprecated dependencies"
          rows={deprecations}
          rowKey={(item) => item.current}
          columns={DEPRECATION_COLUMNS}
          initialCap={20}
        />
      )}
    </details>
  );
}

function RenovateHistory(props: {
  readonly renovate: RenovateFacet;
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
  readonly openMerges: boolean;
}): React.JSX.Element {
  const { renovate, range, onRangeChange, openMerges } = props;
  const ecosystems = Object.entries(renovate.ecosystemCounts)
    .sort((a, b) => b[1] - a[1])
    .map(([key, value]) => ({ key, label: key, value }));
  const updateTypes = UPDATE_TYPES.filter(
    (key) => (renovate.updateTypeCounts[key] ?? 0) > 0,
  ).map((key) => ({
    key,
    label: key,
    value: renovate.updateTypeCounts[key] ?? 0,
    severity: TYPE_SEVERITY[key],
  }));

  return (
    <SectionBlock
      title="Backlog & velocity"
      actions={<RangePicker value={range} onChange={onRangeChange} />}
    >
      <div className="chart-grid">
        <SeriesChart
          preset="renovate-pending"
          range={range}
          mode="stacked-area"
          title="Backlog by state"
          syncKey="renovate"
        />
        <SeriesChart
          preset="renovate-merges-7d"
          range={range}
          mode="bar"
          title="Dependency merges (7d)"
          syncKey="renovate"
        />
        <SeriesChart
          preset="pr-oldest-age"
          range={range}
          title="Oldest open PR age"
          syncKey="renovate"
        />
        <div className="eng-mix-panel">
          <h3>Ecosystem & update-type mix</h3>
          <StackedMeter
            block
            label="Ecosystem breakdown"
            segments={ecosystems}
          />
          <StackedMeter block label="Update-type mix" segments={updateTypes} />
        </div>
      </div>
      {renovate.mergeHistoryAvailable === false ? (
        <State kind="error">
          Recent dependency merges are unavailable from GitHub.
        </State>
      ) : (
        <details
          className="eng-renovate-disclosure"
          open={openMerges || undefined}
        >
          <summary className="eng-renovate-summary">
            Recent merges ({renovate.recentMerged.length})
          </summary>
          <DataTable
            caption="Recently merged dependency pull requests"
            rows={renovate.recentMerged}
            rowKey={(row) => String(row.number)}
            columns={MERGED_COLUMNS}
            initialCap={20}
            searchPlaceholder="Search merged PRs…"
            searchText={(row) =>
              `${String(row.number)} ${row.title} ${row.branch ?? ""}`
            }
            exportFilename="renovate-recent-merges"
            emptyMessage="No recent dependency merges recorded."
          />
        </details>
      )}
    </SectionBlock>
  );
}

function RenovateBody(props: {
  readonly renovate: RenovateFacet;
  readonly snapshotStale: boolean;
  readonly queue: RenovateQueue;
  readonly grouped: boolean;
  readonly expandedIds: readonly string[];
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
}): React.JSX.Element {
  const { renovate, snapshotStale, queue, grouped, expandedIds } = props;
  const { range, onRangeChange } = props;
  const search = useRouteSearch(renovateSearch);
  return (
    <>
      {grouped ? (
        <RenovateQueueBody
          queue={queue}
          renovate={renovate}
          snapshotStale={snapshotStale}
        />
      ) : (
        <RenovateRanking
          ranking={renovate.ranking}
          latestAttempt={renovate.latestAttempt}
          enrichment={renovate.enrichmentByCandidate}
          expandedIds={expandedIds}
        />
      )}
      <ScanPolicy renovate={renovate} />
      <RenovateHistory
        renovate={renovate}
        range={range}
        onRangeChange={onRangeChange}
        openMerges={search.tab === "merged"}
      />
    </>
  );
}

/** No data at all, which must never read as "nothing to update". */
function Unavailable({
  grouped,
  onRetry,
  children,
}: {
  readonly grouped: boolean;
  readonly onRetry: () => void;
  readonly children: string;
}): React.JSX.Element {
  return grouped ? (
    <State kind="error" action={<Button onClick={onRetry}>Retry</Button>}>
      {`${children} Pending updates are unknown.`}
    </State>
  ) : (
    <State kind="empty">{children}</State>
  );
}

export function RenovatePage(): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const view = useQuery(renovateViewQuery());
  const facetResult = useQuery(facetQuery("renovate"));
  const facet = Loaded.fromQuery(facetResult);
  // The new view is the default, so losing the flag's answer keeps it.
  const grouped = view.data?.grouped ?? true;
  const showQueue = grouped && !view.isPending;
  const { expand } = useRouteSearch(renovateSearch);
  const expandedIds = useMemo(
    () => (expand ?? "").split(",").filter(Boolean),
    [expand],
  );
  const queue = useRenovateQueue(
    showQueue ? facetResult.data?.data : undefined,
    expandedIds,
  );
  const retry = (): void => {
    void facetResult.refetch();
  };
  return (
    <main className="eng-page">
      <title>Renovate · Hub</title>
      {showQueue ? (
        <PageHeading title="Renovate" tabs={<QueueTabs queue={queue} />}>
          <QueueActions queue={queue} />
        </PageHeading>
      ) : (
        <PageHeading title="Renovate" meta="Dependency tracking" />
      )}
      {view.isPending ? (
        <State kind="loading">Loading dependency updates…</State>
      ) : (
        <LoadingBlock
          values={{ facet }}
          fallback={<State kind="loading">Loading dependency updates…</State>}
          renderError={(errors) =>
            isSnapshotUnavailable(errors[0].error) ? (
              <Unavailable grouped={grouped} onRetry={retry}>
                No dependency snapshot is stored yet.
              </Unavailable>
            ) : grouped ? (
              <Unavailable grouped onRetry={retry}>
                Dependency tracking data is unavailable.
              </Unavailable>
            ) : (
              <State kind="error">
                Dependency tracking data is unavailable.
              </State>
            )
          }
        >
          {({ facet: envelope }, meta) => (
            <>
              <StaleNotice errors={meta.errors} />
              {envelope.data === null ? (
                <Unavailable grouped={grouped} onRetry={retry}>
                  No dependency snapshot is stored yet.
                </Unavailable>
              ) : (
                <RenovateBody
                  renovate={envelope.data}
                  snapshotStale={envelope.stale}
                  queue={queue}
                  grouped={grouped}
                  expandedIds={expandedIds}
                  range={range}
                  onRangeChange={setRange}
                />
              )}
            </>
          )}
        </LoadingBlock>
      )}
    </main>
  );
}
