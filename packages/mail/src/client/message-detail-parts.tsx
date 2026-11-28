import {
  DescriptionList,
  Duration,
  ExactTime,
  Section,
  State,
  StatusGlyph,
  type DescriptionItem,
} from "@shepherdjerred/console-ui";
import {
  formatMailClientLabel,
  type AdminMessageDetail,
  type DeliveryAttempt,
} from "@shepherdjerred/mail/shared/contract.ts";
import { useMemo } from "react";

import {
  attemptOutcomeLabel,
  attemptOutcomeSeverity,
  formatDiagnosticSummary,
  messageStatusLabel,
  messageStatusSeverity,
} from "./format.ts";

const NONE = <span className="ui-muted">—</span>;

function callerValue(detail: AdminMessageDetail): React.ReactNode {
  const callerLabel = formatMailClientLabel(detail.clientId);
  return callerLabel === detail.clientId ? (
    <span className="ui-mono">{detail.clientId}</span>
  ) : (
    <>
      {callerLabel}{" "}
      <span className="ui-mono ui-muted">({detail.clientId})</span>
    </>
  );
}

function terminalValue(detail: AdminMessageDetail): React.ReactNode {
  const terminalTimestamp = detail.sentAt ?? detail.failedAt;
  if (terminalTimestamp !== null) {
    return <ExactTime value={terminalTimestamp} precision="second" year />;
  }
  return detail.status === "retrying" ? (
    <span className="ui-muted">
      Next retry{" "}
      <ExactTime value={detail.nextAttemptAt} precision="second" year />
    </span>
  ) : (
    NONE
  );
}

export function MessageMetaGrid({
  detail,
}: {
  readonly detail: AdminMessageDetail;
}): React.JSX.Element {
  const diagnostic = formatDiagnosticSummary(detail);
  const items: readonly DescriptionItem[] = [
    {
      label: "Status",
      value: (
        <StatusGlyph
          severity={messageStatusSeverity(detail.status)}
          label={messageStatusLabel(detail.status)}
        />
      ),
    },
    { label: "Caller", value: callerValue(detail) },
    { label: "Protocol", value: detail.protocol.toUpperCase(), mono: true },
    { label: "Envelope from", value: detail.mailFrom, mono: true },
    { label: "Recipients", value: detail.recipients.join(", "), mono: true },
    {
      label: "From header",
      value: detail.fromHeader.length > 0 ? detail.fromHeader : NONE,
      mono: true,
    },
    { label: "RFC Message-ID", value: detail.rfcMessageId, mono: true },
    { label: "Tag", value: detail.tag ?? NONE, mono: detail.tag !== null },
    {
      label: "Idempotency key",
      value: detail.idempotencyKey ?? NONE,
      mono: detail.idempotencyKey !== null,
    },
    {
      label: "Created",
      value: <ExactTime value={detail.createdAt} precision="second" year />,
    },
    { label: "Sent / failed", value: terminalValue(detail) },
    {
      label: diagnostic.label,
      value: diagnostic.value,
      mono: true,
      wide: true,
      ...(diagnostic.isError ? { severity: "error" as const } : {}),
    },
  ];
  return <DescriptionList items={items} label="Message metadata" />;
}

export function AttemptsTable({
  attempts,
}: {
  readonly attempts: readonly DeliveryAttempt[];
}): React.JSX.Element {
  return (
    <Section title="Delivery attempts" count={attempts.length} headingLevel={3}>
      {attempts.length === 0 ? (
        <State kind="empty">No SMTP delivery attempts recorded yet.</State>
      ) : (
        <div
          className="ui-table-scroll"
          role="region"
          aria-label="Delivery attempts"
          tabIndex={0}
        >
          <table className="ui-table" data-stack="">
            <caption className="ui-sr-only">Delivery attempts</caption>
            <thead>
              <tr>
                <th scope="col">Attempt</th>
                <th scope="col">Outcome</th>
                <th scope="col">SMTP Code</th>
                <th scope="col" className="ui-num">
                  Duration
                </th>
                <th scope="col">Finished</th>
                <th scope="col">Response / Error</th>
              </tr>
            </thead>
            <tbody>
              {attempts.map((attempt) => (
                <tr key={attempt.id}>
                  <th scope="row" className="ui-mono">
                    #{String(attempt.attemptNumber)}
                  </th>
                  <td data-label="Outcome">
                    <StatusGlyph
                      severity={attemptOutcomeSeverity(attempt.outcome)}
                      label={attemptOutcomeLabel(attempt.outcome)}
                    />
                  </td>
                  <td data-label="SMTP Code" className="ui-mono">
                    {attempt.smtpCode === null ? "—" : String(attempt.smtpCode)}
                  </td>
                  <td data-label="Duration" className="ui-num">
                    <Duration ms={attempt.durationMs} />
                  </td>
                  <td data-label="Finished" className="ui-muted">
                    <ExactTime
                      value={attempt.finishedAt}
                      precision="second"
                      year
                    />
                  </td>
                  <td
                    data-label="Response / Error"
                    className="ui-mono mail-wrap"
                  >
                    {attempt.error ?? attempt.smtpResponse ?? "—"}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}

export function HeadersTable({
  headers,
}: {
  readonly headers: Readonly<Record<string, string>>;
}): React.JSX.Element {
  const entries = useMemo(
    () =>
      Object.entries(headers).sort(([left], [right]) =>
        left.localeCompare(right),
      ),
    [headers],
  );

  return (
    <Section title="Message headers" count={entries.length} headingLevel={3}>
      {entries.length === 0 ? (
        <State kind="empty">
          No custom headers submitted with this message.
        </State>
      ) : (
        <div
          className="ui-table-scroll"
          role="region"
          aria-label="Message headers"
          tabIndex={0}
        >
          <table className="ui-table" data-stack="">
            <caption className="ui-sr-only">Message headers</caption>
            <thead>
              <tr>
                <th scope="col">Header</th>
                <th scope="col">Value</th>
              </tr>
            </thead>
            <tbody>
              {entries.map(([name, value]) => (
                <tr key={name}>
                  <th scope="row" className="ui-mono">
                    {name}
                  </th>
                  <td data-label="Value" className="ui-mono mail-wrap">
                    {value}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </Section>
  );
}
