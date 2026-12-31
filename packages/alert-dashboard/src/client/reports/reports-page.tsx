import { Button, FigureStrip, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import type { Severity } from "@shepherdjerred/ops-model/severity.ts";
import { useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { useCallback, useMemo } from "react";

import { severeFigure } from "#client/ops/figures.tsx";
import { PageHeading } from "#client/ops/ops-ui.tsx";
import { reportsSearch } from "#client/routes/search.ts";
import { StaleNotice } from "#client/stale-notice.tsx";
import {
  DEFAULT_REPORTS_FEED_TAB,
  type ReportsFeedQueryInput,
  type ReportsFeedTab,
  type ReportsKpis,
} from "#shared/reports-schema";
import "#styles/engineering.css";
import "#styles/reports.css";
import "#styles/visuals.css";

import { reportsFeedQuery, reportsOverviewQuery } from "./reports-api.ts";
import { ReportsFeedSection } from "./reports-feed-section.tsx";
import { parseReportsFeedParams } from "./reports-format.ts";
import { ScheduleMatrix } from "./schedule-matrix.tsx";

export function buildReportsKpis(kpis: ReportsKpis): readonly {
  readonly label: string;
  readonly val: string;
  readonly hint: string;
  readonly sev: Severity;
}[] {
  const allFresh =
    kpis.totalSchedules > 0 && kpis.freshSchedules === kpis.totalSchedules;
  const outboxSev: Severity =
    kpis.failedIncidentEmails > 0
      ? "error"
      : kpis.pendingIncidentEmails > 0
        ? "warning"
        : "ok";
  return [
    {
      label: "Needs review",
      val: String(kpis.needsReviewCount),
      hint:
        kpis.needsReviewCount === 0
          ? "Zero schedules or tasks awaiting sign-off"
          : "Attention verdicts, review PRs, or failed mail",
      sev: kpis.needsReviewCount > 0 ? "warning" : "ok",
    },
    {
      label: "Automated PRs (7d)",
      val: String(kpis.autoPrCount7d),
      hint: "LLM & deterministic PRs opened",
      sev: kpis.autoPrCount7d > 0 ? "info" : "ok",
    },
    {
      label: "Quiet heartbeats (7d)",
      val: String(kpis.quietSkips7d),
      hint: "Unchanged clear daily emails absorbed by Hub",
      sev: "ok",
    },
    {
      label: "Schedule freshness",
      val: `${String(kpis.freshSchedules)} / ${String(kpis.totalSchedules)}`,
      hint: allFresh
        ? "All recurring streams within cadence + grace"
        : `${String(Math.max(0, kpis.totalSchedules - kpis.freshSchedules))} stream stale or awaiting first run`,
      sev: allFresh ? "ok" : "warning",
    },
    {
      label: "Incident outbox",
      val: String(kpis.pendingIncidentEmails + kpis.failedIncidentEmails),
      hint: `${String(kpis.pendingIncidentEmails)} pending · ${String(kpis.failedIncidentEmails)} failed`,
      sev: outboxSev,
    },
  ];
}

/** A filter value for the URL: an empty one removes the key. */
function orUnset(value: string | undefined): string | undefined {
  return value === undefined || value.length === 0 ? undefined : value;
}

export type EngKpiStripItem = {
  readonly label: string;
  readonly val: string;
  readonly hint: string;
  readonly sev: Severity;
};

export function EngKpiStrip({
  items,
}: {
  readonly items: readonly EngKpiStripItem[];
}): React.JSX.Element {
  return (
    <FigureStrip
      layout="wrap"
      label="Key figures"
      figures={items.map((kpi) =>
        severeFigure(kpi.label, kpi.val, kpi.sev, { hint: kpi.hint }),
      )}
    />
  );
}

export function ReportsPage(): React.JSX.Element {
  const search = useRouteSearch(reportsSearch);
  const update = useSearchUpdate();
  const feedQuery = useMemo(() => parseReportsFeedParams(search), [search]);

  const overviewQuery = useQuery(reportsOverviewQuery());
  const feedQueryResult = useQuery(reportsFeedQuery(feedQuery));
  const overview = Loaded.fromQuery(overviewQuery);
  const feed = Loaded.fromQuery(feedQueryResult);

  const refetchAll = useCallback(() => {
    void Promise.all([overviewQuery.refetch(), feedQueryResult.refetch()]);
  }, [feedQueryResult, overviewQuery]);

  const updateQuery = useCallback(
    (patch: Partial<ReportsFeedQueryInput>) => {
      update(
        {
          ...("tab" in patch
            ? {
                tab:
                  patch.tab === DEFAULT_REPORTS_FEED_TAB
                    ? undefined
                    : patch.tab,
              }
            : {}),
          ...("scheduleId" in patch
            ? { scheduleId: orUnset(patch.scheduleId) }
            : {}),
          ...("mailbox" in patch ? { mailbox: orUnset(patch.mailbox) } : {}),
          ...("verdict" in patch ? { verdict: patch.verdict } : {}),
          ...("delivery" in patch ? { delivery: patch.delivery } : {}),
          ...("hasPr" in patch ? { hasPr: patch.hasPr } : {}),
          ...("q" in patch ? { q: orUnset(patch.q) } : {}),
        },
        { replace: true },
      );
    },
    [update],
  );

  // Every filter goes; the tab stays.
  const resetFilters = useCallback(() => {
    update(
      {
        scheduleId: undefined,
        mailbox: undefined,
        verdict: undefined,
        delivery: undefined,
        hasPr: undefined,
        q: undefined,
      },
      { replace: true },
    );
  }, [update]);

  return (
    <main className="eng-page rep-page">
      <title>Reports · Hub</title>
      <PageHeading
        meta="Scheduled reports, digests &amp; outbound mail"
        title="Reports"
      >
        <Button aria-label="Refresh reports" onClick={refetchAll}>
          <RefreshCwIcon aria-hidden="true" /> Refresh
        </Button>
      </PageHeading>
      <LoadingBlock
        values={{ overview }}
        fallback={<State kind="loading">Loading reports…</State>}
        renderError={() => (
          <State
            kind="error"
            action={<Button onClick={refetchAll}>Retry</Button>}
          >
            Reports and outbound mail history are unavailable.
          </State>
        )}
      >
        {({ overview: overviewData }, meta) => {
          const kpis = buildReportsKpis(overviewData.kpis);
          return (
            <>
              <StaleNotice errors={meta.errors} />
              <EngKpiStrip items={kpis} />

              <ScheduleMatrix
                schedules={overviewData.schedules}
                selectedMailbox={feedQuery.mailbox}
                selectedScheduleId={feedQuery.scheduleId}
                onSelectMailbox={(mailbox) => {
                  const tabForMailbox: ReportsFeedTab | undefined =
                    mailbox === "digests@sjer.red"
                      ? "digests"
                      : mailbox === undefined
                        ? undefined
                        : feedQuery.tab === "digests" ||
                            feedQuery.tab === "incidents"
                          ? DEFAULT_REPORTS_FEED_TAB
                          : undefined;
                  updateQuery({
                    mailbox,
                    ...(tabForMailbox === undefined
                      ? {}
                      : { tab: tabForMailbox }),
                  });
                }}
                onToggleSchedule={(scheduleId) => {
                  const nextScheduleId =
                    feedQuery.scheduleId === scheduleId
                      ? undefined
                      : scheduleId;
                  const isDigestSchedule =
                    nextScheduleId === "ops-digest-daily" ||
                    nextScheduleId === "ops-digest-weekly";
                  const tabForSchedule: ReportsFeedTab | undefined =
                    nextScheduleId === undefined
                      ? undefined
                      : isDigestSchedule
                        ? feedQuery.tab === "all"
                          ? undefined
                          : "digests"
                        : feedQuery.tab === "digests" ||
                            feedQuery.tab === "incidents" ||
                            feedQuery.tab === "agent-tasks"
                          ? DEFAULT_REPORTS_FEED_TAB
                          : undefined;
                  updateQuery({
                    scheduleId: nextScheduleId,
                    ...(tabForSchedule === undefined
                      ? {}
                      : { tab: tabForSchedule }),
                  });
                }}
              />

              <ReportsFeedSection
                feed={feed}
                searchInput={search.q ?? ""}
                query={feedQuery}
                onUpdateQuery={updateQuery}
                onResetFilters={resetFilters}
                onRetry={() => {
                  void feedQueryResult.refetch();
                }}
              />
            </>
          );
        }}
      </LoadingBlock>
    </main>
  );
}
