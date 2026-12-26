import type { FailureReportSummary } from "@shepherdjerred/browser/report-contract";
import { Chip, Section, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";

import { StaleNotice } from "#client/stale-notice.tsx";

import { browserReportsQuery } from "./api.ts";
import { formatTimestamp, matchesQuery } from "./fleet-hosts-section.tsx";

export function reportProfile(report: {
  readonly profileName: string | null;
}): string {
  return report.profileName ?? "temporary profile";
}

function FailureRow({
  report,
}: {
  readonly report: FailureReportSummary;
}): React.JSX.Element {
  return (
    <li className="hub-browsers-row">
      <div className="hub-browsers-row-head">
        <Link
          to="/browsers/reports/$reportId"
          params={{ reportId: report.id }}
          className="hub-browsers-link hub-browsers-title"
        >
          {report.reason}
        </Link>
        <span className="hub-browsers-muted">
          {formatTimestamp(report.createdAt)}
        </span>
      </div>
      <span className="hub-browsers-url">{report.url}</span>
      <div className="hub-browsers-chips">
        <Chip>{report.scope}</Chip>
        <Chip>{reportProfile(report)}</Chip>
        {report.hasScreenshot ? null : <Chip>no screenshot</Chip>}
      </div>
    </li>
  );
}

/** Pages that failed in the last seven days, newest first. */
export function BrowserFailuresSection({
  host,
  query,
  limit,
}: {
  readonly host: string | undefined;
  readonly query: string | undefined;
  readonly limit?: number;
}): React.JSX.Element {
  const reportsQuery = useQuery(browserReportsQuery());
  return (
    <LoadingBlock
      values={{ reports: Loaded.fromQuery(reportsQuery, ["reports"]) }}
      fallback={<State kind="loading">Loading browser failures…</State>}
      renderError={(errors) => (
        <State kind="error">
          Unable to load browser failures: {Loaded.messageOf(errors[0].error)}
        </State>
      )}
    >
      {({ reports }, meta) => {
        const matching = reports.filter(
          (report) =>
            (host === undefined || report.host === host) &&
            matchesQuery(query, [
              report.id,
              report.reason,
              report.url,
              report.title,
              report.profileName,
              report.scope,
            ]),
        );
        const shown = matching.slice(0, limit);
        return (
          <Section
            title="Failures"
            count={matching.length}
            {...(shown.length < matching.length
              ? {
                  actions: (
                    <Link
                      to="/browsers"
                      search={{ tab: "failures" }}
                      className="hub-browsers-link"
                    >
                      Show all failures
                    </Link>
                  ),
                }
              : {})}
          >
            <StaleNotice errors={meta.errors} label="Browser failures" />
            {shown.length === 0 ? (
              <State kind="empty">
                {reports.length === 0
                  ? "No browser failures in the last 7 days."
                  : "No browser failures match these filters."}
              </State>
            ) : (
              <ul className="hub-browsers-list">
                {shown.map((report) => (
                  <FailureRow key={report.id} report={report} />
                ))}
              </ul>
            )}
          </Section>
        );
      }}
    </LoadingBlock>
  );
}
