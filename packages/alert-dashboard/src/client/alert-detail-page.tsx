import { Temporal } from "@js-temporal/polyfill";
import {
  Button,
  ButtonLink,
  type Severity,
  State,
  StatusGlyph,
  Section as SectionBlock,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { ExternalLinkIcon } from "lucide-react";
import { useMemo } from "react";
import { z } from "zod";

import { occurrencePreviewRange } from "./preview-range.ts";
import { HubBackLink } from "./back-link.tsx";
import { StaleNotice } from "./stale-notice.tsx";
import { formatInstant } from "./time.ts";
import { useTRPC } from "./trpc.ts";
import { UplotChart, type ChartSeries } from "#client/charts/uplot-chart.tsx";
import {
  AlertOccurrenceIdSchema,
  type AlertDetail,
  type Previews,
} from "#shared/schema";
import { epochNanosecondsToInstantText } from "#shared/time";
import { AlertSeverity } from "./ledger-severity.tsx";
import { PageHeading } from "./ops/ops-ui.tsx";

/** A preview's status as a glyph and its word. */
const PREVIEW_STATUS: Readonly<
  Record<
    Previews["prometheus"]["status"],
    { readonly tone: Severity; readonly label: string }
  >
> = {
  available: { tone: "ok", label: "Available" },
  error: { tone: "error", label: "Error" },
  unavailable: { tone: "unknown", label: "Unavailable" },
};

const PrometheusMatrixBodySchema = z.object({
  resultType: z.literal("matrix"),
  result: z.array(
    z.object({
      metric: z.record(z.string(), z.string()),
      values: z.array(z.tuple([z.number(), z.string()])),
    }),
  ),
});

const PrometheusMatrixEnvelopeSchema = z.union([
  PrometheusMatrixBodySchema,
  z
    .object({ data: PrometheusMatrixBodySchema })
    .transform((envelope) => envelope.data),
]);

function formatMetricName(
  metric: Readonly<Record<string, string>>,
  fallbackIndex: number,
): string {
  const entries = Object.entries(metric).filter(([key]) => key !== "__name__");
  return entries.length > 0
    ? entries.map(([key, val]) => `${key}="${val}"`).join(", ")
    : (metric["__name__"] ?? `series ${String(fallbackIndex + 1)}`);
}

export function parsePrometheusMatrixSeries(
  raw: unknown,
): readonly ChartSeries[] | null {
  const parsed = PrometheusMatrixEnvelopeSchema.safeParse(raw);
  if (!parsed.success || parsed.data.result.length === 0) return null;
  const usedNames = new Set<string>();
  const series: ChartSeries[] = [];
  for (const [index, entry] of parsed.data.result.entries()) {
    const points: [number, number][] = [];
    for (const [timestamp, rawValue] of entry.values) {
      const numeric = Number(rawValue);
      if (Number.isFinite(timestamp) && Number.isFinite(numeric))
        points.push([timestamp, numeric]);
    }
    if (points.length === 0) continue;
    const baseName = formatMetricName(entry.metric, index);
    const name = usedNames.has(baseName)
      ? `${baseName} (${String(index + 1)})`
      : baseName;
    usedNames.add(name);
    series.push({ name, points });
  }
  return series.length > 0 ? series : null;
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

export function Preview({
  title,
  value,
  enablePrometheusChart = false,
}: {
  title: string;
  value: Previews["prometheus"];
  enablePrometheusChart?: boolean;
}): React.JSX.Element {
  const matrixSeries =
    enablePrometheusChart && value.status === "available"
      ? parsePrometheusMatrixSeries(value.data)
      : null;
  return (
    <section className="preview">
      <div className="preview-heading">
        <h3>{title}</h3>
        <StatusGlyph
          severity={PREVIEW_STATUS[value.status].tone}
          label={PREVIEW_STATUS[value.status].label}
        />
      </div>
      {value.status === "available" ? (
        <>
          <code>{value.query}</code>
          {matrixSeries === null ? (
            <pre>{JSON.stringify(value.data, null, 2)}</pre>
          ) : (
            <>
              <div className="query-chart">
                <UplotChart
                  height={200}
                  label={`${title}: ${value.query}`}
                  series={matrixSeries}
                  unit="count"
                />
              </div>
              <details className="query-raw">
                <summary className="query-raw-summary">
                  Raw Prometheus JSON
                </summary>
                <pre>{JSON.stringify(value.data, null, 2)}</pre>
              </details>
            </>
          )}
        </>
      ) : (
        <p>{value.reason}</p>
      )}
    </section>
  );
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

function AlertDetailContent({
  id,
}: {
  id: AlertDetail["id"];
}): React.JSX.Element {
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
              {Loaded.match(previewsValue, {
                loading: () => (
                  <State kind="loading">Loading bounded previews…</State>
                ),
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
                        title="Prometheus"
                        value={data.prometheus}
                      />
                      <Preview title="Loki" value={data.loki} />
                      <Preview title="Tempo" value={data.tempo} />
                    </div>
                  </>
                ),
              })}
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
