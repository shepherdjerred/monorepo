import { Section, State } from "@shepherdjerred/console-ui";
import { pillSeverity } from "#client/visuals/pill.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import {
  DigestKindSchema,
  type DigestKind,
} from "@shepherdjerred/ops-model/digest.ts";
import { useQuery } from "@tanstack/react-query";
import { useParams } from "react-router";

import { HubBackLink } from "#client/back-link.tsx";
import {
  ChangeTimeline,
  IncidentPanel,
  PageHeading,
  VerdictBanner,
  TrendPanel,
} from "#client/ops/ops-ui.tsx";
import { SignalList } from "#client/ops/signal-list.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import type { DigestRunDetail } from "#shared/reports-schema";
import "#styles/engineering.css";
import "#styles/reports.css";
import "#styles/visuals.css";

import {
  DetailViewTabs,
  EmailPreviewPanel,
  useDetailViewMode,
} from "./email-preview-panel.tsx";
import { digestRunDetailQuery, isReportsNotFound } from "./reports-api.ts";
import { deliveryStatusMeta, formatPacificFull } from "./reports-format.ts";

export function DigestRunBody({
  detail,
}: {
  readonly detail: DigestRunDetail;
}): React.JSX.Element {
  const { viewMode, setView } = useDetailViewMode();
  const statusMeta = deliveryStatusMeta(detail.status);
  const { report } = detail;

  return (
    <>
      <PageHeading
        lead={
          <HubBackLink to="/reports?tab=digests" label="Reports · Digests" />
        }
        meta={
          detail.kind === "weekly"
            ? "Weekly operations review"
            : "Daily operations digest"
        }
        title={detail.subject}
      />

      <div className="rep-heading-badges">
        <span className="visual-pill" data-sev={pillSeverity(statusMeta.tone)}>
          {statusMeta.label}
        </span>
        {detail.skipReason === undefined ? null : (
          <span className="visual-pill">{detail.skipReason}</span>
        )}
        <code className="rep-mailbox-chip">{detail.periodKey}</code>
        <code className="rep-mailbox-chip">{detail.mailboxTo}</code>
      </div>

      <DetailViewTabs
        ariaLabel="Digest detail view"
        idPrefix="digest-view"
        viewMode={viewMode}
        onSelect={setView}
      />

      <div
        role="tabpanel"
        id={`digest-view-panel-${viewMode}`}
        aria-labelledby={`digest-view-tab-${viewMode}`}
        className="rep-detail-page"
      >
        {viewMode === "email" ? (
          <EmailPreviewPanel
            htmlBody={detail.htmlBody}
            plainBody={detail.plainBody}
            metadata={[
              { label: "Status", value: statusMeta.label, mono: false },
              {
                label: "From → To",
                value: `${detail.mailboxFrom} → ${detail.mailboxTo}`,
              },
              {
                label: "Period",
                value: `${detail.kind} · ${detail.periodKey}`,
              },
              {
                label: "Sent at",
                value: formatPacificFull(detail.sentAt),
              },
            ]}
          />
        ) : (
          <>
            <VerdictBanner
              severity={report.status.severity}
              summary={report.status.summary}
              label="Digest period status"
            >
              {formatPacificFull(report.periodStart)} –{" "}
              {formatPacificFull(report.periodEnd)}
              {report.status.stale ? " · stale snapshot" : ""}
            </VerdictBanner>

            <div className="review-grid">
              {report.trends.length === 0 ? null : (
                <TrendPanel trends={report.trends} />
              )}
              <IncidentPanel incidents={report.incidents} />
            </div>

            <div className="ui-columns">
              <Section title="Needs your review" count={report.needsMe.length}>
                <SignalList
                  signals={report.needsMe}
                  empty="Nothing waiting on your review."
                />
              </Section>

              <Section title="Attention" count={report.attention.length}>
                <SignalList
                  signals={report.attention}
                  empty="Zero attention signals."
                />
              </Section>
            </div>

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
                />
              </Section>

              <Section title="Changes">
                <ChangeTimeline changes={report.changes} />
              </Section>
            </div>
          </>
        )}
      </div>
    </>
  );
}

function DigestRunLoader(p: {
  readonly kind: DigestKind;
  readonly periodKey: string;
}): React.JSX.Element {
  const detail = Loaded.fromQuery(
    useQuery(digestRunDetailQuery(p.kind, p.periodKey)),
  );
  return (
    <main className="rep-detail-page">
      <title>Digest · Hub</title>
      <LoadingBlock
        values={{ detail }}
        fallback={<State kind="loading">Loading digest…</State>}
        renderError={(errors) =>
          isReportsNotFound(errors[0].error) ? (
            <State kind="empty">Digest archive not found.</State>
          ) : (
            <State kind="error">Digest archive is unavailable.</State>
          )
        }
      >
        {({ detail: value }, meta) => (
          <>
            <title>{`${value.subject} · Hub`}</title>
            <StaleNotice errors={meta.errors} />
            <DigestRunBody detail={value} />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}

export function DigestRunPage(): React.JSX.Element {
  const params = useParams();
  const kindParsed = DigestKindSchema.safeParse(params["kind"]);
  const periodKey = params["periodKey"]?.trim();
  if (
    periodKey === undefined ||
    periodKey.length === 0 ||
    !kindParsed.success
  ) {
    return (
      <main>
        <title>Digest not found · Hub</title>
        <State kind="empty">Digest archive not found.</State>
      </main>
    );
  }
  return <DigestRunLoader kind={kindParsed.data} periodKey={periodKey} />;
}
