import { Temporal } from "@js-temporal/polyfill";
import {
  Banner,
  Button,
  ButtonLink,
  State,
  Section as SectionBlock,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { APP_HOSTS } from "@shepherdjerred/ops-model/tool-links.ts";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { CheckIcon, ExternalLinkIcon, PlusIcon } from "lucide-react";
import { useMemo, useState } from "react";

import { Preview } from "./alerts/alert-detail-previews.tsx";
import { occurrencePreviewRange } from "./preview-range.ts";
import { HubBackLink } from "./back-link.tsx";
import { StaleNotice } from "./stale-notice.tsx";
import { formatInstant } from "./time.ts";
import { useTRPC } from "./trpc.ts";
import { InvestigatePanel } from "#client/ops/investigate/investigate-panel.tsx";
import { openQuickCreateIssue } from "#modules/tracker/store.ts";
import {
  AlertOccurrenceIdSchema,
  type AlertDetail,
  type Previews,
} from "#shared/schema";
import { epochNanosecondsToInstantText } from "#shared/time";
import { AlertSeverity } from "./ledger-severity.tsx";
import { PageHeading } from "./ops/ops-ui.tsx";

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

/** An external link drawn as console-ui's 28px button, opening a new tab. */
function ExternalButton({
  href,
  children,
}: {
  readonly href: string;
  readonly children: string;
}): React.JSX.Element {
  return (
    <ButtonLink href={href} rel="noreferrer" target="_blank">
      {children} <ExternalLinkIcon aria-hidden="true" />
    </ButtonLink>
  );
}

function AlertMetadataPanel({
  value,
}: {
  readonly value: AlertDetail;
}): React.JSX.Element {
  const annotations = deduplicatedAnnotations(value.annotations, value.summary);
  return (
    <SectionBlock title="Metadata">
      <dl className="def-table">
        <div>
          <dt>Fingerprint</dt>
          <dd className="mono">{value.fingerprint}</dd>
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
      <h3 className="def-subhead">Labels</h3>
      <div className="label-list">
        {Object.entries(value.labels).map(([key, label]) => (
          <code key={key}>
            {key}={label}
          </code>
        ))}
      </div>
      <h3 className="def-subhead">Annotations</h3>
      <div className="label-list">
        {annotations.map(([key, annotation]) => (
          <code key={key}>
            {key}={annotation}
          </code>
        ))}
      </div>
    </SectionBlock>
  );
}

function renderObservabilityPreviews(
  previewsValue: Loaded<Previews>,
): React.JSX.Element {
  return Loaded.match(previewsValue, {
    loading: () => <State kind="loading">Loading bounded previews…</State>,
    error: () => (
      <State kind="error">
        Previews are unavailable; alert details remain available.
      </State>
    ),
    available: (data, previewMeta) => (
      <>
        {/*
          The previews are their own dependency: the outer
          LoadingBlock joins only `alertValue`, so a failed preview
          refetch over cached previews is invisible to the page's
          StaleNotice. Without this the old Prometheus/Loki/Tempo
          values read as current.
        */}
        <StaleNotice errors={previewMeta.errors} />
        <div className="preview-grid">
          <Preview
            enablePrometheusChart
            kind="prometheus"
            title="Prometheus"
            value={data.prometheus}
          />
          <Preview kind="loki" title="Loki" value={data.loki} />
          <Preview kind="tempo" title="Tempo" value={data.tempo} />
        </div>
      </>
    ),
  });
}

function AlertDetailContent({
  id,
}: {
  id: AlertDetail["id"];
}): React.JSX.Element {
  const [acknowledged, setAcknowledged] = useState(false);
  const trpc = useTRPC();
  const alert = useInfiniteQuery(
    trpc.alerts.byId.infiniteQueryOptions(
      { id, limit: 100 },
      { getNextPageParam: (lastPage) => lastPage.deliveriesNextCursor },
    ),
  );
  const now = useMemo(() => Temporal.Now.instant(), []);
  const range =
    alert.data?.pages[0] === undefined
      ? occurrencePreviewRange(
          {
            openedAt: epochNanosecondsToInstantText(
              now.subtract({ minutes: 5 }).epochNanoseconds,
            ),
            resolvedAt: null,
          },
          now,
        )
      : occurrencePreviewRange(alert.data.pages[0], now);
  const previewInput = {
    id,
    ...range,
  };
  const previews = useQuery({
    ...trpc.previews.get.queryOptions(previewInput),
    enabled: alert.data?.pages[0] !== undefined,
  });
  const alertValue = Loaded.fromQuery(alert, ["alert"]);
  const previewsValue = Loaded.fromQuery(previews, ["previews"]);
  return (
    <LoadingBlock
      values={{ alert: alertValue }}
      fallback={
        <main>
          <State kind="loading">Loading alert…</State>
        </main>
      }
      renderError={() => (
        <main>
          <State kind="error">Alert not found.</State>
        </main>
      )}
    >
      {({ alert: loadedAlert }, meta) => {
        const value = loadedAlert.pages[0];
        if (value === undefined) throw new Error("Alert detail page was empty");
        const deliveries = loadedAlert.pages.flatMap((page) => page.deliveries);
        const dashboardUrl = value.annotations["dashboard_url"];
        const runbookUrl = value.annotations["runbook_url"];
        const isHouse = value.labels["category"] === "household";
        return (
          <main className="ledger alert-detail">
            <title>{`${value.alertname} · Hub`}</title>
            <PageHeading
              lead={
                <HubBackLink
                  to={isHouse ? "/house" : "/alerts"}
                  label={isHouse ? "House" : "Active alerts"}
                />
              }
              title={value.alertname}
              meta={value.summary}
            >
              <AlertSeverity severity={value.severity} />
              <span className="state">{value.lifecycleState}</span>
              {value.suppressionState === "none" ? null : (
                <span className="suppression">{value.suppressionState}</span>
              )}
              <Button
                variant="primary"
                onClick={() => {
                  openQuickCreateIssue({
                    teamKey: "AI",
                    title: `[Alert] ${value.alertname}${value.namespace === null ? "" : ` (${value.namespace})`}: ${value.summary}`,
                    description: [
                      `Alert: **${value.alertname}** (${value.severity})`,
                      `Namespace: \`${value.namespace ?? "—"}\``,
                      `Opened: ${value.openedAt}`,
                      `Hub link: ${APP_HOSTS.hub}/alerts/${value.id}`,
                    ].join("\n"),
                    urgency: value.severity === "critical" ? "high" : "medium",
                    impact: value.severity === "critical" ? "high" : "medium",
                    labels: ["Bug"],
                    contextLabel: `Alert ${value.alertname}`,
                  });
                }}
              >
                <PlusIcon aria-hidden="true" />
                Create linked issue
              </Button>
              <Button
                onClick={() => {
                  setAcknowledged(true);
                }}
              >
                <CheckIcon aria-hidden="true" />
                {acknowledged ? "Acknowledged" : "Acknowledge"}
              </Button>
              {runbookUrl === undefined ? null : (
                <ExternalButton href={runbookUrl}>Runbook</ExternalButton>
              )}
              {dashboardUrl === undefined ? null : (
                <ExternalButton href={dashboardUrl}>Dashboard</ExternalButton>
              )}
              {value.generatorUrl === null ? null : (
                <ExternalButton href={value.generatorUrl}>
                  Source
                </ExternalButton>
              )}
            </PageHeading>
            {acknowledged ? (
              <div className="trk-banner-wrap">
                <Banner severity="ok" role="status">
                  Alert {value.alertname} acknowledged in this session.
                </Banner>
              </div>
            ) : null}
            <StaleNotice errors={meta.errors} />
            <div className="detail-columns">
              <AlertMetadataPanel value={value} />
              <SectionBlock title="Lifecycle">
                <div
                  className="ui-table-scroll"
                  role="region"
                  aria-label="Lifecycle"
                  tabIndex={0}
                >
                  <table className="ui-table" aria-label="Lifecycle">
                    <thead>
                      <tr>
                        <th scope="col">When</th>
                        <th scope="col">Event</th>
                        <th scope="col">Source</th>
                      </tr>
                    </thead>
                    <tbody>
                      {value.events.map((event) => (
                        <tr key={event.id}>
                          <td className="mono">
                            <time dateTime={event.occurredAt}>
                              {formatInstant(event.occurredAt)}
                            </time>
                          </td>
                          <th scope="row">{event.type.replaceAll("_", " ")}</th>
                          <td>{event.source}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              </SectionBlock>
            </div>
            <SectionBlock title="Webhook evidence">
              {deliveries.length === 0 ? (
                <p className="ledger-note">
                  No webhook delivery observed for this occurrence. It may have
                  been discovered by reconciliation.
                </p>
              ) : (
                <div
                  className="ui-table-scroll"
                  role="region"
                  aria-label="Webhook evidence"
                  tabIndex={0}
                >
                  <table className="ui-table" aria-label="Webhook evidence">
                    <thead>
                      <tr>
                        <th scope="col">Received</th>
                        <th scope="col">Delivery</th>
                        <th scope="col">Group key</th>
                        <th scope="col">Payload</th>
                      </tr>
                    </thead>
                    <tbody>
                      {deliveries.map((delivery) => (
                        <tr key={delivery.id}>
                          <td className="mono">
                            <time dateTime={delivery.receivedAt}>
                              {formatInstant(delivery.receivedAt)}
                            </time>
                          </td>
                          <th scope="row">
                            {delivery.status} · {delivery.receiver}
                          </th>
                          <td className="mono evidence-key">
                            {delivery.groupKey}
                          </td>
                          <td className="mono">
                            sha256:{delivery.payloadHash.slice(0, 12)} · raw{" "}
                            {delivery.rawPayloadRetained
                              ? "retained"
                              : "expired"}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
              {alert.hasNextPage ? (
                <div className="ui-section-foot">
                  <Button
                    disabled={alert.isFetchingNextPage}
                    onClick={() => void alert.fetchNextPage()}
                  >
                    {alert.isFetchingNextPage
                      ? "Loading evidence…"
                      : "Load more evidence"}
                  </Button>
                </div>
              ) : null}
            </SectionBlock>
            <SectionBlock title="Observability previews">
              {renderObservabilityPreviews(previewsValue)}
            </SectionBlock>
            <SectionBlock title="Investigate">
              <InvestigatePanel
                namespace={value.namespace ?? undefined}
                initialFromMs={
                  Temporal.Instant.from(range.from).epochMilliseconds
                }
                initialToMs={Temporal.Instant.from(range.to).epochMilliseconds}
              />
            </SectionBlock>
          </main>
        );
      }}
    </LoadingBlock>
  );
}

export function AlertDetailPage({
  id: rawId,
}: {
  readonly id: string;
}): React.JSX.Element {
  const id = AlertOccurrenceIdSchema.safeParse(rawId);
  if (id.success) return <AlertDetailContent id={id.data} />;
  return (
    <main>
      <title>Alert not found · Hub</title>
      <State kind="error">Alert not found.</State>
    </main>
  );
}
