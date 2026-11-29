import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { RenovateFacet } from "@shepherdjerred/ops-model/facets.ts";
import { useQuery } from "@tanstack/react-query";
import { useSearchParams } from "react-router";

import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";
import { facetQuery, isSnapshotUnavailable } from "#client/ops/ops-api.ts";
import { PageHeading, RangePicker } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import { DataTable, StackedMeter } from "#client/visuals/index.ts";
import type { SeriesRange } from "#shared/ops-schema";
import "#styles/engineering.css";

import {
  DEPRECATION_COLUMNS,
  LEGACY_UPDATE_COLUMNS,
  MERGED_COLUMNS,
  TYPE_COLOR,
  UPDATE_TYPES,
} from "./renovate-helpers.tsx";
import { RenovateRanking } from "./renovate-ranking.tsx";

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
    color: TYPE_COLOR[key],
  }));

  return (
    <section className="eng-renovate-ranking" aria-label="Dependency history">
      <div className="charts-heading">
        <h2 className="block-heading">Backlog & velocity</h2>
        <RangePicker value={range} onChange={onRangeChange} />
      </div>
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
          <StackedMeter label="Ecosystem breakdown" segments={ecosystems} />
          <StackedMeter label="Update-type mix" segments={updateTypes} />
        </div>
      </div>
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
    </section>
  );
}

function RenovateBody(props: {
  readonly renovate: RenovateFacet;
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
}): React.JSX.Element {
  const { renovate, range, onRangeChange } = props;
  const [params] = useSearchParams();
  return (
    <>
      <RenovateRanking
        ranking={renovate.ranking}
        latestAttempt={renovate.latestAttempt}
        enrichment={renovate.enrichmentByCandidate}
        expandedIds={(params.get("expand") ?? "").split(",").filter(Boolean)}
      />
      {renovate.ranking === undefined && renovate.items.length > 0 ? (
        <DataTable
          caption="Previous dependency snapshot"
          rows={renovate.items}
          rowKey={(row) => row.id}
          columns={LEGACY_UPDATE_COLUMNS}
          initialCap={20}
        />
      ) : null}
      <ScanPolicy renovate={renovate} />
      <RenovateHistory
        renovate={renovate}
        range={range}
        onRangeChange={onRangeChange}
        openMerges={params.get("tab") === "merged"}
      />
    </>
  );
}

export function RenovatePage(): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const facet = Loaded.fromQuery(useQuery(facetQuery("renovate")));
  return (
    <main className="eng-page">
      <title>Renovate · Hub</title>
      <PageHeading title="Renovate" meta="Dependency tracking" />
      <LoadingBlock
        values={{ facet }}
        fallback={
          <div className="loading-state">Loading dependency updates…</div>
        }
        renderError={(errors) =>
          isSnapshotUnavailable(errors[0].error) ? (
            <div className="empty-state">
              No dependency snapshot is stored yet.
            </div>
          ) : (
            <div className="error-state">
              Dependency tracking data is unavailable.
            </div>
          )
        }
      >
        {({ facet: envelope }, meta) => (
          <>
            <StaleNotice errors={meta.errors} />
            {envelope.data === null ? (
              <div className="empty-state">
                No dependency snapshot is stored yet.
              </div>
            ) : (
              <RenovateBody
                renovate={envelope.data}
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
