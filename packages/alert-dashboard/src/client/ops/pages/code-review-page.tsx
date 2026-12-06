import { RouterLink } from "@shepherdjerred/console-client";
import {
  DataTable,
  FigureStrip,
  Section as SectionBlock,
  StackedMeter,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { MonorepoCodeReview } from "@shepherdjerred/ops-model/facets.ts";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import {
  APP_HOSTS,
  temporalWorkflowLink,
} from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useMemo } from "react";

import { SeriesChart } from "#client/charts/series-chart.tsx";
import { useRange } from "#client/charts/use-range.ts";
import { severeFigure } from "#client/ops/figures.tsx";
import { facetQuery, isSnapshotUnavailable } from "#client/ops/ops-api.ts";
import { PageHeading, RangePicker } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import {
  buildProviderColumns,
  ProviderDetail,
  sortedProvidersFor,
  totalAssignmentsFor,
} from "./code-review-providers.tsx";
import { formatValue } from "#shared/ops-format";
import type { SeriesRange } from "#shared/ops-schema";
import "#styles/engineering.css";

const COORDINATOR_LINK = temporalWorkflowLink("code-review-coordinator");

function resolvePoolCardState(codeReview: MonorepoCodeReview): {
  severity: Severity;
  value: string;
  hint: string;
} {
  if (!codeReview.enabled) {
    return {
      severity: "warning",
      value: `${String(codeReview.readyProvidersCount)} / ${String(codeReview.activeProvidersCount)}`,
      hint: "Gate disabled in Flags",
    };
  }
  if (!codeReview.coordinatorObserved) {
    return {
      severity: "unknown",
      value: `— / ${String(codeReview.activeProvidersCount)}`,
      hint: "Coordinator state unavailable",
    };
  }
  const severity: Severity =
    codeReview.activeProvidersCount === 0 ||
    codeReview.readyProvidersCount === 0
      ? "warning"
      : "ok";
  const hint =
    codeReview.coolingDownProvidersCount > 0
      ? `${String(codeReview.coolingDownProvidersCount)} provider(s) cooling down`
      : "Weighted round-robin ready";
  return {
    severity,
    value: `${String(codeReview.readyProvidersCount)} / ${String(codeReview.activeProvidersCount)}`,
    hint,
  };
}

function resolveCoordinatorCardState(codeReview: MonorepoCodeReview): {
  value: string;
  hint: string;
} {
  if (!codeReview.coordinatorObserved) {
    return { value: "—", hint: "Coordinator state unavailable" };
  }
  return {
    value: formatValue(codeReview.coordinatorProcessedCount, "count"),
    hint: codeReview.coordinatorRunning
      ? "Singleton workflow running"
      : "Coordinator idle",
  };
}

function CodeReviewBody({
  codeReview,
  range,
  onRangeChange,
}: {
  readonly codeReview: MonorepoCodeReview;
  readonly range: SeriesRange;
  readonly onRangeChange: (next: SeriesRange) => void;
}): React.JSX.Element {
  const o = codeReview.outcomes7d;
  const blockingTotal = o.blockingFindings + o.p0Veto + o.reviewWithdrawn;
  const totalOutcomes =
    o.clean +
    o.priorRound +
    o.threadsResolved +
    o.quotaExempt +
    o.providerTimeout +
    o.allSkipped +
    blockingTotal;
  const savedPct =
    totalOutcomes > 0 ? Math.round((o.priorRound / totalOutcomes) * 100) : 0;

  const poolCard = resolvePoolCardState(codeReview);
  const coordinatorCard = resolveCoordinatorCardState(codeReview);

  const totalAssignments7d = useMemo(
    () => totalAssignmentsFor(codeReview),
    [codeReview],
  );

  const sortedProviders = useMemo(
    () => sortedProvidersFor(codeReview),
    [codeReview],
  );

  const columns = useMemo(
    () => buildProviderColumns(totalAssignments7d),
    [totalAssignments7d],
  );

  return (
    <>
      <div className="eng-meters-grid">
        <div className="eng-mix-panel">
          <StackedMeter
            block
            label="7d ci/code-review gate outcomes"
            segments={[
              {
                key: "clean",
                label: "Clean review",
                value: o.clean,
                severity: "ok",
              },
              {
                key: "prior-round",
                label: "Prior-round saved",
                value: o.priorRound,
                tone: "accent",
              },
              {
                key: "resolved",
                label: "Threads resolved",
                value: o.threadsResolved,
                severity: "info",
              },
              {
                key: "timeout",
                label: "Timeout fallback",
                value: o.providerTimeout,
                severity: "warning",
              },
              {
                key: "quota-exempt",
                label: "Quota-exempt pass",
                value: o.quotaExempt,
                severity: "unknown",
              },
              {
                key: "skipped",
                label: "Skipped",
                value: o.allSkipped,
              },
              {
                key: "blocking",
                label: "Blocking P0/P1",
                value: blockingTotal,
                severity: "error",
              },
            ]}
          />
        </div>

        <FigureStrip
          layout="wrap"
          label="Code review pool"
          figures={[
            severeFigure(
              "Active review pool",
              poolCard.value,
              poolCard.severity,
              { hint: poolCard.hint },
            ),
            {
              label: "Assignments (7d)",
              value: formatValue(totalAssignments7d, "count"),
              hint: "Across all providers",
            },
            {
              label: "Re-reviews saved (7d)",
              value: formatValue(o.priorRound, "count"),
              hint: `${String(savedPct)}% of 7d PR pushes conserved`,
            },
            {
              label: "Median turnaround (7d)",
              value: formatValue(codeReview.medianDurationSeconds7d, "seconds"),
              hint: `p95 ${formatValue(codeReview.p95DurationSeconds7d, "seconds")}`,
            },
            {
              label: "Coordinator events",
              value: coordinatorCard.value,
              hint: coordinatorCard.hint,
            },
            {
              label: "Cooling down",
              value: codeReview.coordinatorObserved
                ? formatValue(codeReview.coolingDownProvidersCount, "count")
                : "—",
              hint: codeReview.coordinatorObserved
                ? "Providers in cooldown now"
                : "Coordinator state unavailable",
            },
          ]}
        />
      </div>

      <SectionBlock title="Gate outcomes (7d)">
        <FigureStrip
          layout="wrap"
          label="Gate outcomes (7d)"
          figures={[
            { label: "Clean review", value: formatValue(o.clean, "count") },
            {
              label: "Prior-round saved",
              value: formatValue(o.priorRound, "count"),
            },
            {
              label: "Threads resolved",
              value: formatValue(o.threadsResolved, "count"),
            },
            {
              label: "Quota-exempt pass",
              value: formatValue(o.quotaExempt, "count"),
            },
            {
              label: "Timeout fallback",
              value: formatValue(o.providerTimeout, "count"),
            },
            { label: "Skipped", value: formatValue(o.allSkipped, "count") },
            {
              label: "Blocking findings",
              value: formatValue(o.blockingFindings, "count"),
            },
            { label: "P0 veto", value: formatValue(o.p0Veto, "count") },
            {
              label: "Review withdrawn",
              value: formatValue(o.reviewWithdrawn, "count"),
            },
          ]}
        />
        <p className="eng-code-review-note">
          Provider and gate figures are 7-day aggregates from the ops snapshot;
          the charts below follow the selected range. Providers with weight 0
          are standby and receive no new assignments.
        </p>
      </SectionBlock>

      <SectionBlock
        title="Usage over time"
        actions={<RangePicker value={range} onChange={onRangeChange} />}
      >
        <div className="chart-grid">
          <SeriesChart
            preset="pr-code-review-assignments"
            range={range}
            mode="bar"
            title="Code review assignments by provider"
            syncKey="code-review"
          />
          <SeriesChart
            preset="pr-code-review-outcomes"
            range={range}
            mode="bar"
            title="Code review gate outcomes"
            syncKey="code-review"
          />
        </div>
      </SectionBlock>

      <SectionBlock
        title="Provider pool"
        actions={
          <div className="eng-heading-links">
            <a
              className="eng-ext-link"
              href={APP_HOSTS.flags}
              target="_blank"
              rel="noreferrer"
            >
              Flags weights
              <ExternalLinkIcon aria-hidden="true" />
            </a>
            <a
              className="eng-ext-link"
              href={COORDINATOR_LINK.url}
              target="_blank"
              rel="noreferrer"
            >
              Coordinator workflow
              <ExternalLinkIcon aria-hidden="true" />
            </a>
          </div>
        }
      >
        <DataTable
          caption="PR code-review provider pool"
          hideCaption
          rows={sortedProviders}
          rowKey={(row) => row.id}
          rowLabel={(row) => row.displayName}
          columns={columns}
          initialCap={10}
          searchPlaceholder="Search provider or status…"
          searchText={(row) =>
            `${row.displayName} ${row.id} ${row.tier} ${row.status}`
          }
          exportFilename="code-review-providers"
          emptyMessage="No PR code-review providers registered."
          renderExpanded={(row) => (
            <ProviderDetail row={row} totalAssignments7d={totalAssignments7d} />
          )}
        />
      </SectionBlock>
    </>
  );
}

/** Compact pool summary for the Monorepo page; the detail lives on /code-review. */
export function MonorepoCodeReviewSummary({
  codeReview,
}: {
  readonly codeReview: MonorepoCodeReview;
}): React.JSX.Element {
  const o = codeReview.outcomes7d;
  const poolCard = resolvePoolCardState(codeReview);
  const totalAssignments7d = totalAssignmentsFor(codeReview);

  return (
    <SectionBlock
      id="code-review"
      title="PR code review pool"
      actions={
        <RouterLink className="eng-ext-link" href="/code-review">
          Open Code review
        </RouterLink>
      }
    >
      <FigureStrip
        layout="wrap"
        label="Code review pool"
        figures={[
          severeFigure(
            "Active review pool",
            poolCard.value,
            poolCard.severity,
            {
              hint: poolCard.hint,
            },
          ),
          {
            label: "Assignments (7d)",
            value: formatValue(totalAssignments7d, "count"),
            hint: "Across all providers",
          },
          {
            label: "Re-reviews saved (7d)",
            value: formatValue(o.priorRound, "count"),
            hint: "Prior-round reviews conserved",
          },
          {
            label: "Median turnaround (7d)",
            value: formatValue(codeReview.medianDurationSeconds7d, "seconds"),
            hint: `p95 ${formatValue(codeReview.p95DurationSeconds7d, "seconds")}`,
          },
        ]}
      />
    </SectionBlock>
  );
}

export function CodeReviewPage(): React.JSX.Element {
  const [range, setRange] = useRange("7d");
  const facet = Loaded.fromQuery(useQuery(facetQuery("monorepo")));

  return (
    <main className="eng-page">
      <title>Code review · Hub</title>
      <PageHeading title="Code review" meta="PR review providers & usage" />
      <LoadingBlock
        values={{ facet }}
        fallback={<State kind="loading">Loading Code review…</State>}
        renderError={(errors) =>
          isSnapshotUnavailable(errors[0].error) ? (
            <State kind="empty">No Monorepo facet has been ingested yet.</State>
          ) : (
            <State kind="error">Code review data is unavailable.</State>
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
            ) : envelope.data.codeReview === undefined ? (
              <State kind="empty">
                No code-review telemetry in the latest Monorepo snapshot yet.
                The Temporal ops-snapshot workflow posts one every five minutes.
              </State>
            ) : (
              <CodeReviewBody
                codeReview={envelope.data.codeReview}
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
