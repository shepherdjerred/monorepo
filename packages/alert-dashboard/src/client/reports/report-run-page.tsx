import { ButtonLink, State, StatusGlyph } from "@shepherdjerred/console-ui";
import { pillSeverity } from "#client/visuals/pill.ts";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { TOOL_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useState } from "react";
import { useParams } from "react-router";

import { HubBackLink } from "#client/back-link.tsx";
import { PageHeading } from "#client/ops/ops-ui.tsx";
import { StaleNotice } from "#client/stale-notice.tsx";
import type { ReportRunDetail } from "#shared/reports-schema";
import "#styles/engineering.css";
import "#styles/reports.css";
import "#styles/visuals.css";

import {
  DetailViewTabs,
  EmailPreviewPanel,
  useDetailViewMode,
} from "./email-preview-panel.tsx";
import {
  EvidenceReceiptsExplorer,
  ProvenanceAndHistoryPanel,
} from "./report-run-evidence.tsx";
import {
  ChecksBreakdown,
  FindingsExplorer,
  RemediationBanner,
  SynthesisPanel,
} from "./report-run-sections.tsx";
import { isReportsNotFound, reportRunDetailQuery } from "./reports-api.ts";
import {
  deliveryStatusMeta,
  formatPacificFull,
  verdictLabel,
  verdictToSeverity,
} from "./reports-format.ts";

export function ReportRunBody({
  detail,
}: {
  readonly detail: ReportRunDetail;
}): React.JSX.Element {
  const { viewMode, setView } = useDetailViewMode();
  const [highlightedReceiptId, setHighlightedReceiptId] = useState<
    string | null
  >(null);
  const { report } = detail;
  const delivery = deliveryStatusMeta(detail.deliveryStatus);

  return (
    <>
      <PageHeading
        lead={<HubBackLink to="/reports" label="Reports" />}
        meta={detail.eyebrow}
        title={detail.subject}
      />

      <div className="rep-heading-badges">
        <StatusGlyph severity={verdictToSeverity(report.verdict)} />
        <span className="visual-pill">
          {verdictLabel(report.verdict)} · {report.execution}
        </span>
        <span className="visual-pill" data-sev={pillSeverity(delivery.tone)}>
          {delivery.label}
        </span>
        <code className="rep-mailbox-chip">{detail.mailboxTo}</code>
        <span className="rep-heading-actions">
          {report.remediation?.prUrl === undefined ? null : (
            <ButtonLink
              href={report.remediation.prUrl}
              target="_blank"
              rel="noreferrer"
            >
              Review pull request
              <ExternalLinkIcon aria-hidden="true" />
            </ButtonLink>
          )}
          {report.provenance.temporalUrl === undefined ? null : (
            <ButtonLink
              href={report.provenance.temporalUrl}
              target="_blank"
              rel="noreferrer"
            >
              View workflow run
              <ExternalLinkIcon aria-hidden="true" />
            </ButtonLink>
          )}
          {report.provenance.repoSha === undefined ? null : (
            <ButtonLink
              href={`${TOOL_HOSTS.github}/commit/${encodeURIComponent(report.provenance.repoSha)}`}
              target="_blank"
              rel="noreferrer"
            >
              <span className="mono">
                Commit {report.provenance.repoSha.slice(0, 12)}
              </span>
              <ExternalLinkIcon aria-hidden="true" />
            </ButtonLink>
          )}
        </span>
      </div>

      <p className="rep-headline">{report.headline}</p>

      <DetailViewTabs
        ariaLabel="Report detail view"
        idPrefix="run-view"
        viewMode={viewMode}
        onSelect={setView}
      />

      <div
        role="tabpanel"
        id={`run-view-panel-${viewMode}`}
        aria-labelledby={`run-view-tab-${viewMode}`}
        className="rep-detail-page"
      >
        {viewMode === "email" ? (
          <EmailPreviewPanel
            htmlBody={detail.htmlBody}
            plainBody={detail.plainBody}
            metadata={[
              { label: "Delivery", value: delivery.label, mono: false },
              {
                label: "From → To",
                value: `${detail.mailboxFrom} → ${detail.mailboxTo}`,
              },
              {
                label: "Message ID",
                value: detail.messageId ?? detail.skipReason ?? "—",
              },
              {
                label: "Accepted",
                value: formatPacificFull(detail.acceptedAt),
              },
            ]}
          />
        ) : (
          <>
            <RemediationBanner report={report} />
            <SynthesisPanel report={report} />
            <FindingsExplorer
              findings={report.findings}
              onSelectReceipt={setHighlightedReceiptId}
            />
            <ChecksBreakdown
              checks={report.checks}
              onSelectReceipt={setHighlightedReceiptId}
            />
            <EvidenceReceiptsExplorer
              evidence={report.evidence}
              highlightedReceiptId={highlightedReceiptId}
            />
            <ProvenanceAndHistoryPanel detail={detail} />
          </>
        )}
      </div>
    </>
  );
}

function ReportRunLoader({ id }: { readonly id: string }): React.JSX.Element {
  const detail = Loaded.fromQuery(useQuery(reportRunDetailQuery(id)));
  return (
    <main className="rep-detail-page">
      <title>Report run · Hub</title>
      <LoadingBlock
        values={{ detail }}
        fallback={<State kind="loading">Loading report run…</State>}
        renderError={(errors) =>
          isReportsNotFound(errors[0].error) ? (
            <State kind="empty">Report run not found.</State>
          ) : (
            <State kind="error">Report run is unavailable.</State>
          )
        }
      >
        {({ detail: value }, meta) => (
          <>
            <title>{`${value.subject} · Hub`}</title>
            <StaleNotice errors={meta.errors} />
            <ReportRunBody detail={value} />
          </>
        )}
      </LoadingBlock>
    </main>
  );
}

export function ReportRunPage(): React.JSX.Element {
  const params = useParams();
  const id = params["id"]?.trim();
  if (id === undefined || id.length === 0) {
    return (
      <main>
        <title>Report run not found · Hub</title>
        <State kind="empty">Report run not found.</State>
      </main>
    );
  }
  return <ReportRunLoader id={id} />;
}
