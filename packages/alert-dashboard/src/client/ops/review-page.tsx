import { Section, State, Tabs } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import {
  DigestKindSchema,
  type DigestKind,
} from "@shepherdjerred/ops-model/digest.ts";

import { reviewQuery } from "./ops-api.ts";
import {
  ChangeTimeline,
  IncidentPanel,
  PageHeading,
  VerdictBanner,
  TrendPanel,
} from "./ops-ui.tsx";
import { SignalList } from "./signal-list.tsx";
import { SeriesChart } from "#client/charts/series-chart.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import { reviewSearch } from "#client/routes/search.ts";
import { formatInstant } from "#client/time.ts";
import type { DigestReport } from "#shared/ops-schema";

const PERIOD_OPTIONS = DigestKindSchema.options.map((option) => ({
  value: option,
  label: option === "weekly" ? "Week" : "Day",
}));

/** The verdict for the period, then its numbers. */
function ReviewLead({
  report,
}: {
  readonly report: DigestReport;
}): React.JSX.Element {
  return (
    <>
      <VerdictBanner
        severity={report.status.severity}
        summary={report.status.summary}
        label="Status"
      >
        {formatInstant(report.periodStart)} – {formatInstant(report.periodEnd)}
      </VerdictBanner>
      <div className="review-grid">
        {report.trends.length === 0 ? null : (
          <TrendPanel trends={report.trends} />
        )}
        <IncidentPanel incidents={report.incidents} />
      </div>
    </>
  );
}

/** The lists that take reading: what is new, beside what changed. */
function ReviewLists({
  report,
}: {
  readonly report: DigestReport;
}): React.JSX.Element {
  return (
    <div className="ui-columns">
      <Section
        title={
          report.kind === "daily"
            ? "New since the last digest"
            : "New this period"
        }
        count={report.newSinceLast.length}
      >
        <SignalList
          signals={report.newSinceLast}
          empty="Nothing new."
          label={
            report.kind === "daily"
              ? "New since the last digest"
              : "New this period"
          }
        />
      </Section>
      <Section title="Changes">
        <ChangeTimeline changes={report.changes} />
      </Section>
    </div>
  );
}

/**
 * The report fills the top and the bottom of the page; the charts between
 * them read Prometheus on their own, so they are not held behind it. The top
 * block keeps its height while the report loads, so the charts do not jump
 * when it lands.
 */
export function ReviewPage(): React.JSX.Element {
  const kind: DigestKind = useRouteSearch(reviewSearch).kind ?? "weekly";
  const update = useSearchUpdate();
  const report = Loaded.fromQuery(useQuery(reviewQuery(kind)));
  return (
    <main>
      <title>Review · Hub</title>
      <PageHeading title="Review">
        <Tabs
          label="Period"
          options={PERIOD_OPTIONS}
          value={kind}
          onChange={(option) => {
            update({ kind: option }, { replace: true });
          }}
        />
      </PageHeading>
      <div
        className={`review-lead review-lead-${kind}`}
        aria-busy={report.status === "loading"}
      >
        <LoadingBlock
          values={{ report }}
          fallback={<State kind="loading">Loading review…</State>}
          renderError={() => (
            <State kind="error">The review is unavailable.</State>
          )}
        >
          {({ report: value }, meta) => (
            <>
              <StaleNotice errors={meta.errors} />
              <ReviewLead report={value} />
            </>
          )}
        </LoadingBlock>
      </div>
      <Section title="Trends">
        <div className="chart-grid">
          <SeriesChart preset="prs-merged" range="90d" />
          <SeriesChart preset="alerts-firing" range="30d" />
          <SeriesChart preset="ai-cost-by-source" range="30d" />
          <SeriesChart preset="bugsink-unresolved" range="90d" />
        </div>
      </Section>
      {/* The top block already reports loading and failure. */}
      <LoadingBlock
        values={{ report }}
        fallback={null}
        renderError={() => null}
      >
        {({ report: value }) => <ReviewLists report={value} />}
      </LoadingBlock>
    </main>
  );
}
