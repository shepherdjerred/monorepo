import type {
  BrimOverviewOutput,
  PriorityState,
  QuotaReading,
} from "#shared/contract.ts";
import {
  Banner,
  Button,
  Chip,
  HeaderBar,
  Meter,
  RelativeTime,
  Section,
  State,
  type Severity,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { StaleBanner } from "#client/components/stale-banner.tsx";
import {
  cocoaToIso,
  formatCurrency,
  formatProviderName,
  formatShortTime,
  isCocoaTimestampFresh,
  prioritySeverity,
} from "#client/format.ts";
import { useTRPC } from "#client/trpc.ts";

function readingSeverity(status: QuotaReading["status"]): Severity {
  switch (status) {
    case "current": {
      return "ok";
    }
    case "sign_in_required": {
      return "warning";
    }
    case "unavailable": {
      return "error";
    }
    case "disabled":
    case "not_reporting": {
      return "unknown";
    }
  }
}

function readingLabel(status: QuotaReading["status"]): string {
  switch (status) {
    case "current": {
      return "Current";
    }
    case "sign_in_required": {
      return "Sign in on MacBook";
    }
    case "unavailable": {
      return "Unavailable";
    }
    case "disabled": {
      return "Disabled";
    }
    case "not_reporting": {
      return "Not reporting";
    }
  }
}

function QuotasGrid({
  overview,
  reporting,
}: {
  readonly overview: BrimOverviewOutput;
  readonly reporting: boolean;
}): React.JSX.Element {
  if (overview.quotas.length === 0) {
    return (
      <State kind="empty">
        No provider quota readings have been reported yet.
      </State>
    );
  }

  return (
    <div className="agents-quota-grid">
      {overview.quotas.map((reading) => {
        const effectiveStatus =
          !reporting && reading.status === "current"
            ? "not_reporting"
            : reading.status;
        const snapshot = reading.snapshot;
        return (
          <article key={reading.provider} className="agents-quota-card">
            <header className="agents-quota-head">
              <h3>{formatProviderName(reading.provider)}</h3>
              <Chip severity={readingSeverity(effectiveStatus)}>
                {readingLabel(effectiveStatus)}
              </Chip>
            </header>
            {snapshot === undefined ? (
              <p className="agents-muted">No active snapshot.</p>
            ) : (
              <>
                <div className="agents-muted">
                  {[
                    snapshot.accountLabel ?? null,
                    snapshot.plan?.name ?? null,
                    snapshot.plan?.monthlyCostUSD == null
                      ? null
                      : `${formatCurrency(snapshot.plan.monthlyCostUSD)}/mo`,
                  ]
                    .flatMap((part) =>
                      part !== null && part.length > 0 ? [part] : [],
                    )
                    .join(" · ") || "—"}
                </div>
                <div className="agents-quota-windows">
                  {snapshot.windows.map((window) => {
                    const resetIso = cocoaToIso(window.resetAt);
                    return (
                      <Meter
                        key={window.id}
                        block
                        label={window.label}
                        value={window.usedPercent ?? null}
                        max={100}
                        detail={
                          resetIso === null
                            ? undefined
                            : `Resets ${formatShortTime(resetIso)}`
                        }
                      />
                    );
                  })}
                </div>
                <div className="agents-muted">
                  {`Updated ${formatShortTime(cocoaToIso(snapshot.sourceTimestamp))}`}
                </div>
              </>
            )}
          </article>
        );
      })}
    </div>
  );
}

function BillingTable({
  overview,
  reporting,
}: {
  readonly overview: BrimOverviewOutput;
  readonly reporting: boolean;
}): React.JSX.Element {
  if (overview.billing.length === 0) {
    return <State kind="empty">No API billing snapshots recorded yet.</State>;
  }

  return (
    <div
      className="agents-table-wrap ui-table-scroll"
      role="region"
      aria-label="API billing snapshots"
      tabIndex={0}
    >
      <table className="ui-table">
        <thead>
          <tr>
            <th scope="col">Platform</th>
            <th scope="col">Month to date</th>
            <th scope="col">Projected</th>
            <th scope="col">Credits remaining</th>
            <th scope="col">Status</th>
          </tr>
        </thead>
        <tbody>
          {overview.billing.map((entry) => {
            const effectiveStatus =
              !reporting && entry.status === "current"
                ? "not_reporting"
                : entry.status;
            const snapshot = entry.snapshot;
            return (
              <tr key={entry.platform}>
                <td>
                  <strong>{formatProviderName(entry.platform)}</strong>
                  {snapshot === undefined ||
                  snapshot.workspaceNames.length === 0 ? null : (
                    <div className="agents-muted">
                      {snapshot.workspaceNames.join(", ")}
                    </div>
                  )}
                </td>
                <td className="ui-num">
                  {snapshot === undefined
                    ? "—"
                    : formatCurrency(snapshot.monthlySpend)}
                </td>
                <td className="ui-num">
                  {snapshot === undefined
                    ? "—"
                    : formatCurrency(snapshot.projectedSpend)}
                </td>
                <td className="ui-num">
                  {snapshot?.creditsRemaining == null
                    ? "—"
                    : formatCurrency(snapshot.creditsRemaining)}
                </td>
                <td>
                  <Chip severity={readingSeverity(effectiveStatus)}>
                    {readingLabel(effectiveStatus)}
                  </Chip>
                </td>
              </tr>
            );
          })}
        </tbody>
      </table>
    </div>
  );
}

function PrioritiesTable({
  priorities,
}: {
  readonly priorities: readonly PriorityState[];
}): React.JSX.Element {
  if (priorities.length === 0) {
    return (
      <State kind="empty">
        No Herdr terminal priorities are currently set.
      </State>
    );
  }

  return (
    <div
      className="agents-table-wrap ui-table-scroll"
      role="region"
      aria-label="Herdr terminal priorities"
      tabIndex={0}
    >
      <table className="ui-table">
        <thead>
          <tr>
            <th scope="col">Priority</th>
            <th scope="col">Terminal</th>
            <th scope="col">Machine</th>
            <th scope="col">Title</th>
            <th scope="col">State</th>
            <th scope="col">Updated</th>
          </tr>
        </thead>
        <tbody>
          {priorities.map((item) => (
            <tr key={`${item.coreId}:${item.terminalId}`}>
              <td>
                <Chip severity={prioritySeverity(item.priority)}>
                  {item.priority === null
                    ? "Cleared"
                    : item.priority.toUpperCase()}
                </Chip>
              </td>
              <td className="ui-mono">
                {`hc://${item.coreId}/${item.terminalId}`}
              </td>
              <td>{item.machineName ?? item.coreId}</td>
              <td>{item.title ?? "—"}</td>
              <td>
                <Chip severity={item.ended ? "unknown" : "ok"}>
                  {item.ended ? "Ended" : "Active"}
                </Chip>
              </td>
              <td className="agents-muted">
                {item.updatedAt === null ? (
                  "—"
                ) : (
                  <RelativeTime value={item.updatedAt} />
                )}
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

export function QuotasPage(): React.JSX.Element {
  const trpc = useTRPC();
  const overviewQuery = useQuery(
    trpc.brim.overview.queryOptions({ includeQuotaHistory: false }),
  );
  const prioritiesQuery = useQuery(trpc.brim.priorities.queryOptions());

  return (
    <>
      <HeaderBar
        title="Quotas & Priorities"
        titleId="main-heading"
        meta="Subscription quotas, billing, archive sync & Herdr priorities"
      />

      <main id="main" className="agents-main">
        <LoadingBlock
          values={{
            overview: Loaded.fromQuery(overviewQuery, ["brimOverview"]),
          }}
          fallback={<State kind="loading">Loading quotas and billing…</State>}
          renderError={(errors) => (
            <State
              kind="error"
              action={
                <Button
                  onClick={() => {
                    void overviewQuery.refetch();
                  }}
                >
                  Retry
                </Button>
              }
            >
              Failed to load Brim overview: {Loaded.messageOf(errors[0].error)}
            </State>
          )}
        >
          {({ overview }, meta) => {
            const reporting = isCocoaTimestampFresh(
              overview.collector.expiresAt,
            );
            const collectedIso = cocoaToIso(overview.collector.collectedAt);

            return (
              <>
                <StaleBanner errors={meta.errors} label="Quotas overview" />

                <Banner
                  severity={reporting ? "ok" : "warning"}
                  label={reporting ? "Collector active" : "Collector stale"}
                >
                  {collectedIso === null
                    ? "MacBook quota collector has not reported yet."
                    : `MacBook quota collector last reported ${formatShortTime(collectedIso)}.`}
                </Banner>

                <Section
                  title="Provider quota windows"
                  count={overview.quotas.length}
                >
                  <QuotasGrid overview={overview} reporting={reporting} />
                </Section>

                <Section title="API billing" count={overview.billing.length}>
                  <BillingTable overview={overview} reporting={reporting} />
                </Section>

                <Section
                  title="Archive sync devices"
                  count={overview.archive.devices.length}
                  actions={
                    <span className="agents-muted">
                      {overview.archive.lastSuccessfulSyncAt === null
                        ? "Sync pending"
                        : `Last sync ${formatShortTime(overview.archive.lastSuccessfulSyncAt)}`}
                    </span>
                  }
                >
                  {overview.archive.devices.length === 0 ? (
                    <State kind="empty">No archive devices indexed yet.</State>
                  ) : (
                    <div
                      className="agents-table-wrap ui-table-scroll"
                      role="region"
                      aria-label="Archive sync devices"
                      tabIndex={0}
                    >
                      <table className="ui-table">
                        <thead>
                          <tr>
                            <th scope="col">Device</th>
                            <th scope="col">Machine ID</th>
                            <th scope="col">Last archived</th>
                            <th scope="col">Last indexed</th>
                          </tr>
                        </thead>
                        <tbody>
                          {overview.archive.devices.map((device) => (
                            <tr key={device.machineId}>
                              <td>{device.displayName}</td>
                              <td className="ui-mono">{device.machineId}</td>
                              <td>{formatShortTime(device.lastArchivedAt)}</td>
                              <td>{formatShortTime(device.lastIndexedAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  )}
                </Section>
              </>
            );
          }}
        </LoadingBlock>

        <LoadingBlock
          values={{
            priorities: Loaded.fromQuery(prioritiesQuery, ["brimPriorities"]),
          }}
          fallback={<State kind="loading">Loading Herdr priorities…</State>}
          renderError={(errors) => (
            <State
              kind="error"
              action={
                <Button
                  onClick={() => {
                    void prioritiesQuery.refetch();
                  }}
                >
                  Retry
                </Button>
              }
            >
              Failed to load priorities: {Loaded.messageOf(errors[0].error)}
            </State>
          )}
        >
          {({ priorities }, meta) => (
            <Section
              title="Herdr terminal priorities"
              count={priorities.priorities.length}
            >
              <StaleBanner errors={meta.errors} label="Priorities" />
              <PrioritiesTable priorities={priorities.priorities} />
            </Section>
          )}
        </LoadingBlock>
      </main>
    </>
  );
}
