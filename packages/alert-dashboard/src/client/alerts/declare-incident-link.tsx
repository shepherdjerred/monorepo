import { RouterLink } from "@shepherdjerred/console-client";
import {
  ButtonLink,
  CopyButton,
  Section as SectionBlock,
} from "@shepherdjerred/console-ui";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { SirenIcon } from "lucide-react";

import { formatInstant } from "#client/time.ts";
import type { AlertDetail } from "#shared/schema";

/** Opens the declare form filled in with what the alert already says. */
export function DeclareIncidentLink({
  alert,
}: {
  readonly alert: Pick<AlertDetail, "id" | "alertname" | "summary">;
}): React.JSX.Element {
  const draft = new URLSearchParams({
    title: `${alert.alertname}: ${alert.summary}`,
    summary: `Alert: ${alert.alertname}\nHub link: ${APP_HOSTS.hub}/alerts/${alert.id}`,
  });
  return (
    <ButtonLink
      render={<RouterLink href={`/incidents/new?${draft.toString()}`} />}
    >
      <SirenIcon aria-hidden="true" />
      Declare incident
    </ButtonLink>
  );
}

export function deduplicatedAnnotations(
  annotations: Readonly<Record<string, string>>,
  alertSummary: string,
): readonly (readonly [string, string])[] {
  const summaryText = annotations["summary"]?.trim();
  const normalizedAlertSummary = alertSummary.trim();
  return Object.entries(annotations).filter(([key, value]) => {
    if (key !== "description") return true;
    const trimmed = value.trim();
    return trimmed !== summaryText && trimmed !== normalizedAlertSummary;
  });
}

export function AlertMetadataPanel({
  value,
}: {
  readonly value: AlertDetail;
}): React.JSX.Element {
  const annotations = deduplicatedAnnotations(value.annotations, value.summary);
  const labelEntries = Object.entries(value.labels);
  return (
    <SectionBlock title="Metadata">
      <dl className="def-table">
        <div>
          <dt>Fingerprint</dt>
          <dd className="mono def-copy-cell">
            <span>{value.fingerprint}</span>
            <CopyButton
              text={value.fingerprint}
              label="Copy fingerprint"
              variant="icon"
            />
          </dd>
        </div>
        <div>
          <dt>Namespace</dt>
          <dd className="mono">{value.namespace ?? "—"}</dd>
        </div>
        <div>
          <dt>Opened</dt>
          <dd className="mono">{formatInstant(value.openedAt)}</dd>
        </div>
        <div>
          <dt>Resolved</dt>
          <dd className="mono">{formatInstant(value.resolvedAt)}</dd>
        </div>
        <div>
          <dt>Last seen</dt>
          <dd className="mono">{formatInstant(value.lastSeenAt)}</dd>
        </div>
        <div>
          <dt>Resolution source</dt>
          <dd>{value.resolutionSource ?? "—"}</dd>
        </div>
      </dl>
      {labelEntries.length === 0 ? null : (
        <>
          <h3 className="def-subhead">Labels</h3>
          <div className="label-list">
            {labelEntries.map(([key, label]) => (
              <code key={key}>
                {key}={label}
              </code>
            ))}
          </div>
        </>
      )}
      {annotations.length === 0 ? null : (
        <>
          <h3 className="def-subhead">Annotations</h3>
          <div className="label-list">
            {annotations.map(([key, annotation]) => (
              <code key={key}>
                {key}={annotation}
              </code>
            ))}
          </div>
        </>
      )}
    </SectionBlock>
  );
}
