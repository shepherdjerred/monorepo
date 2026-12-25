import type {
  FailureReport,
  FailureReportDetail,
} from "@shepherdjerred/browser/report-contract";
import { Temporal } from "@js-temporal/polyfill";
import { Chip, Section, State, StatusGlyph } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "@tanstack/react-router";
import { z } from "zod";

import { PageHeading } from "#client/ops/ops-ui.tsx";
import { HubBackLink } from "#client/back-link.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";

import { browserReportQuery } from "./api.ts";
import { reportProfile } from "./failures-section.tsx";
import { formatTimestamp } from "./fleet-hosts-section.tsx";
import "./browsers.css";

const ReportParams = z.object({ reportId: z.string().min(1) });

function clockTime(timestamp: string): string {
  return Temporal.Instant.from(timestamp).toLocaleString(undefined, {
    timeStyle: "medium",
  });
}

function ReportScreenshot({
  detail: { report, screenshotBase64 },
}: {
  readonly detail: FailureReportDetail;
}): React.JSX.Element {
  if (report.screenshot.status !== "saved") {
    return (
      <State kind="empty">
        Screenshot {report.screenshot.status}: {report.screenshot.reason}.
      </State>
    );
  }
  if (screenshotBase64 === null) {
    return <State kind="error">The saved screenshot is missing.</State>;
  }
  const source = `data:image/jpeg;base64,${screenshotBase64}`;
  return (
    <img
      className="hub-browsers-shot"
      src={source}
      alt={`Page when it failed: ${report.title === "" ? report.url : report.title}`}
    />
  );
}

function ReportSteps({
  steps,
}: {
  readonly steps: FailureReport["steps"];
}): React.JSX.Element {
  if (steps.length === 0) {
    return <State kind="empty">No steps were recorded.</State>;
  }
  return (
    <ol className="hub-browsers-list">
      {steps.map((step) => (
        <li
          key={`${step.timestamp} ${step.step}`}
          className="hub-browsers-log-row"
        >
          <time className="hub-browsers-muted" dateTime={step.timestamp}>
            {clockTime(step.timestamp)}
          </time>
          <span className="hub-browsers-identity">
            <StatusGlyph
              severity={step.ok ? "ok" : "error"}
              label={step.ok ? "Worked" : "Failed"}
            />
            <span className="hub-browsers-url">{step.step}</span>
            {step.count > 1 ? <Chip>{`×${String(step.count)}`}</Chip> : null}
          </span>
        </li>
      ))}
    </ol>
  );
}

function ReportLog({
  entries,
}: {
  readonly entries: readonly {
    readonly timestamp: string;
    readonly text: string;
  }[];
}): React.JSX.Element {
  return (
    <ul className="hub-browsers-list">
      {entries.map((entry, index) => (
        <li
          // One page can log the same line twice in a millisecond.
          key={`${entry.timestamp} ${String(index)}`}
          className="hub-browsers-log-row"
        >
          <time className="hub-browsers-muted" dateTime={entry.timestamp}>
            {clockTime(entry.timestamp)}
          </time>
          <span className="hub-browsers-url">{entry.text}</span>
        </li>
      ))}
    </ul>
  );
}

function ReportBody({
  detail,
}: {
  readonly detail: FailureReportDetail;
}): React.JSX.Element {
  const { report } = detail;
  return (
    <>
      <div className="hub-browsers-row">
        <span className="hub-browsers-title">{report.reason}</span>
        <span className="hub-browsers-url">{report.url}</span>
        <div className="hub-browsers-chips">
          <Chip>{formatTimestamp(report.createdAt)}</Chip>
          <Chip>{report.host}</Chip>
          <Chip>{report.scope}</Chip>
          <Chip>{reportProfile(report)}</Chip>
          <Chip>
            {report.source === "caller"
              ? "reported by the job"
              : "caught by the browser"}
          </Chip>
        </div>
        <span className="hub-browsers-mono">
          toolkit browser reports view {report.id}
        </span>
      </div>
      <Section title="Screenshot">
        <ReportScreenshot detail={detail} />
      </Section>
      <Section title="Steps" count={report.steps.length}>
        <ReportSteps steps={report.steps} />
      </Section>
      {report.failedRequests.length === 0 ? null : (
        <Section title="Failed requests" count={report.failedRequests.length}>
          <ReportLog
            entries={report.failedRequests.map((request) => ({
              timestamp: request.timestamp,
              text: `${
                request.status === null
                  ? (request.error ?? "no answer")
                  : String(request.status)
              } ${request.method} ${request.url}`,
            }))}
          />
        </Section>
      )}
      {report.browserErrors.length === 0 ? null : (
        <Section title="Browser errors" count={report.browserErrors.length}>
          <ReportLog
            entries={report.browserErrors.map((entry) => ({
              timestamp: entry.timestamp,
              text: entry.message,
            }))}
          />
        </Section>
      )}
    </>
  );
}

export function BrowserReportPageView(): React.JSX.Element {
  const { reportId } = ReportParams.parse(useParams({ strict: false }));
  const reportQuery = useQuery(browserReportQuery(reportId));
  return (
    <main className="hub-browsers-page">
      <title>Browser failure · Hub</title>
      <PageHeading
        title="Browser failure"
        lead={
          <HubBackLink
            to="/browsers?tab=failures"
            label="Browsers · Failures"
          />
        }
      />
      <LoadingBlock
        values={{ detail: Loaded.fromQuery(reportQuery, ["report"]) }}
        fallback={<State kind="loading">Loading failure report…</State>}
        renderError={(errors) => (
          <State kind="error">
            Unable to load this report. Reports are kept for 7 days.{" "}
            {Loaded.messageOf(errors[0].error)}
          </State>
        )}
      >
        {({ detail }, meta) => (
          <>
            <StaleNotice errors={meta.errors} label="Failure report" />
            <ReportBody detail={detail} />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}
