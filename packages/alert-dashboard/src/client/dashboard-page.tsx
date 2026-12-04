import {
  Button,
  Field,
  type FieldControlProps,
  type Figure,
  FigureStrip,
  SearchField,
  State,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { skipToken, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { RefreshCwIcon } from "lucide-react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { useState } from "react";

import { AlertTable } from "./alert-table.tsx";
import { PageHeading } from "./ops/ops-ui.tsx";
import { alertsSearch, type AlertsSearch } from "./routes/search.ts";
import { StaleNotice } from "./stale-notice.tsx";
import { age } from "./time.ts";
import { useTRPC } from "./trpc.ts";
import {
  AlertListInputSchema,
  LifecycleStateSchema,
  SeveritySchema,
  SuppressionStateSchema,
  type AlertScope,
  type AlertView,
  type Summary,
} from "#shared/schema";

const WATCHDOG_ALERTNAME = "Watchdog";

export function isWatchdogForcedByFilters(params: AlertsSearch): boolean {
  if (params.severity === "unknown") return true;
  const search = (params.q ?? "").trim().toLowerCase();
  return search.includes("watchdog");
}

export function shouldShowWatchdog(params: AlertsSearch): boolean {
  return params.watchdog === "1" || isWatchdogForcedByFilters(params);
}

export function filterWatchdogAlerts(
  alerts: readonly AlertView[],
  params: AlertsSearch,
): {
  visibleAlerts: readonly AlertView[];
  watchdogCount: number;
  showWatchdog: boolean;
} {
  const watchdogCount = alerts.filter(
    (alert) => alert.alertname === WATCHDOG_ALERTNAME,
  ).length;
  const showWatchdog = shouldShowWatchdog(params);
  const visibleAlerts = showWatchdog
    ? alerts
    : alerts.filter((alert) => alert.alertname !== WATCHDOG_ALERTNAME);
  return { visibleAlerts, watchdogCount, showWatchdog };
}

export function watchdogToggleLabel(
  showWatchdog: boolean,
  watchdogCount: number,
): string {
  const suffix = watchdogCount > 0 ? ` (${String(watchdogCount)})` : "";
  return showWatchdog ? `Hide Watchdog${suffix}` : `Show Watchdog${suffix}`;
}

function suppressionFromParam(raw: string | undefined): string | undefined {
  if (raw === undefined || raw === "") return "none";
  return raw === "all" ? undefined : raw;
}

function suppressionSelectValue(raw: string | undefined): string {
  return raw === undefined || raw === "none" ? "" : raw;
}

function scopedAlertInput(params: AlertsSearch, scope: AlertScope) {
  const search = params.q;
  return AlertListInputSchema.safeParse({
    limit: 100,
    scope,
    severity: params.severity,
    suppressionState: suppressionFromParam(params.suppression),
    lifecycleState: params.state ?? "open",
    search: search === undefined || search === "" ? undefined : search,
  });
}

export function SearchBox({
  initialValue,
  srLabel,
  placeholder,
  onCommit,
}: {
  readonly initialValue: string;
  readonly srLabel: string;
  readonly placeholder: string;
  readonly onCommit: (value: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <SearchField
      label={srLabel}
      value={draft ?? initialValue}
      onChange={(event) => {
        setDraft(event.currentTarget.value);
      }}
      onKeyDown={(event) => {
        // The draft stays until the URL catches up: the caller keys the box by
        // the committed value, so a new value (or Back) starts it afresh.
        if (event.key === "Enter") {
          onCommit(event.currentTarget.value);
        }
      }}
      placeholder={placeholder}
    />
  );
}

export function SuppressionSelect({
  control,
  params,
  update,
}: {
  readonly control: FieldControlProps;
  readonly params: AlertsSearch;
  readonly update: (key: keyof AlertsSearch, value: string) => void;
}): React.JSX.Element {
  return (
    <select
      {...control}
      value={suppressionSelectValue(params.suppression)}
      onChange={(event) => {
        update("suppression", event.currentTarget.value);
      }}
    >
      <option value="">Active (unsuppressed)</option>
      <option value="all">All</option>
      {SuppressionStateSchema.options
        .filter((value) => value !== "none")
        .map((value) => (
          <option key={value} value={value}>
            {value}
          </option>
        ))}
    </select>
  );
}

export type ScopedAlertPageProps = {
  readonly scope: "ops" | "house";
  readonly documentTitle: string;
  /** What the page covers, before the reconciliation age in the header. */
  readonly context?: string;
  readonly heading: string;
  readonly errorText: string;
  readonly refreshAriaLabel: string;
  readonly headerActionsPrefix?: React.ReactNode;
  readonly summaryAriaLabel: string;
  readonly summaryCards: (summary: Summary | undefined) => readonly Figure[];
  readonly renderFilterPrefix: (
    params: AlertsSearch,
    searchValue: string,
    update: (key: keyof AlertsSearch, value: string) => void,
  ) => React.JSX.Element;
  readonly renderFilterSuffix?: (
    params: AlertsSearch,
    items: readonly AlertView[],
    update: (key: keyof AlertsSearch, value: string) => void,
  ) => React.ReactNode;
  readonly loadingText: string;
  readonly loadMoreText: string;
  readonly loadingMoreText: string;
  readonly invalidFiltersText: string;
  readonly renderTable: (
    items: readonly AlertView[],
    params: AlertsSearch,
  ) => React.JSX.Element;
};

export function DashboardPage(): React.JSX.Element {
  return (
    <ScopedAlertPage
      scope="ops"
      documentTitle="Active alerts · Hub"
      heading="Active alerts"
      errorText="Could not load alerts."
      refreshAriaLabel="Refresh alerts"
      summaryAriaLabel="Alert summary"
      summaryCards={(summary) => [
        figure("Open", summary?.open),
        figure("Critical", summary?.critical, "error"),
        figure("Warning", summary?.warning, "warning"),
        figure("Silenced", summary?.silenced),
        figure("Inhibited", summary?.inhibited),
      ]}
      renderFilterPrefix={(params, searchValue, update) => (
        <>
          <SearchBox
            key={searchValue}
            initialValue={searchValue}
            srLabel="Search alerts"
            placeholder="Search name, summary, fingerprint…"
            onCommit={(value) => {
              update("q", value);
            }}
          />
          <ToolbarSelect label="Severity">
            {(control) => (
              <select
                {...control}
                value={params.severity ?? ""}
                onChange={(event) => {
                  update("severity", event.currentTarget.value);
                }}
              >
                <option value="">All</option>
                {SeveritySchema.options.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            )}
          </ToolbarSelect>
          <ToolbarSelect label="Suppression">
            {(control) => (
              <SuppressionSelect
                control={control}
                params={params}
                update={update}
              />
            )}
          </ToolbarSelect>
        </>
      )}
      renderFilterSuffix={(params, items, update) => {
        const { watchdogCount, showWatchdog } = filterWatchdogAlerts(
          items,
          params,
        );
        const forcedByFilter = isWatchdogForcedByFilters(params);
        return (
          <Button
            aria-pressed={showWatchdog}
            className="filter-action"
            disabled={forcedByFilter && params.watchdog !== "1"}
            onClick={() => {
              update("watchdog", params.watchdog === "1" ? "" : "1");
            }}
            type="button"
          >
            {watchdogToggleLabel(showWatchdog, watchdogCount)}
          </Button>
        );
      }}
      loadingText="Loading alerts…"
      loadMoreText="Load more alerts"
      loadingMoreText="Loading more alerts…"
      invalidFiltersText="Invalid active alert filters."
      renderTable={(items, params) => {
        const { visibleAlerts, watchdogCount, showWatchdog } =
          filterWatchdogAlerts(items, params);
        const empty =
          !showWatchdog && watchdogCount > 0
            ? `No alerts match these filters. ${String(watchdogCount)} Watchdog heartbeat hidden.`
            : "All clear — no operational alerts match these filters.";
        return (
          <AlertTable
            alerts={visibleAlerts}
            empty={empty}
            label="Active alerts"
          />
        );
      }}
    />
  );
}

/** A headline figure; a severity colours it only when it is above zero. */
export function figure(
  label: string,
  value: number | undefined,
  severity?: "error" | "warning",
): Figure {
  return {
    label,
    value: value ?? "—",
    ...(severity !== undefined && value !== undefined && value > 0
      ? { severity }
      : {}),
  };
}

/**
 * A toolbar filter: console-ui's inline `Field`, the muted label and the
 * control in one bordered box. `children` renders the control from the
 * props the field wires to its label.
 */
export function ToolbarSelect({
  label,
  children,
}: {
  readonly label: string;
  readonly children: (control: FieldControlProps) => React.ReactNode;
}): React.JSX.Element {
  return (
    <Field label={label} layout="inline">
      {(control) =>
        children({
          ...control,
          className: `${control.className} toolbar-control`,
        })
      }
    </Field>
  );
}

export function ScopedAlertPage(
  props: ScopedAlertPageProps,
): React.JSX.Element {
  const { invalidFiltersText, loadMoreText, loadingMoreText } = props;
  const trpc = useTRPC();
  const params = useRouteSearch(alertsSearch);
  const updateSearch = useSearchUpdate();
  const searchValue = params.q ?? "";
  const input = scopedAlertInput(params, props.scope);
  const summary = useQuery(
    trpc.summary.get.queryOptions({ scope: props.scope }),
  );
  const alerts = useInfiniteQuery(
    trpc.alerts.list.infiniteQueryOptions(
      input.success ? input.data : skipToken,
      {
        getNextPageParam: (lastPage) => lastPage.nextCursor,
      },
    ),
  );
  // The page renders its shell immediately and fills values in as they arrive,
  // so the two dependencies stay separate for display. A dependency that failed
  // but still holds cached data is `degraded`, not `error`, so a failed refresh
  // never blanks the page.
  const summaryValue = Loaded.fromQuery(summary, ["summary"]);
  const alertsValue = Loaded.fromQuery(alerts, ["alerts"]);
  const page = Loaded.all({ summary: summaryValue, alerts: alertsValue });
  const summaryData = Loaded.getOrElse(summaryValue, undefined);
  const items = Loaded.getOrElse(
    Loaded.map(alertsValue, (data) =>
      data.pages.flatMap((entry) => entry.items),
    ),
    [],
  );
  const update = (key: keyof AlertsSearch, value: string): void => {
    updateSearch({ [key]: value === "" ? undefined : value });
  };
  const refetchAll = (): void => {
    void Promise.all([summary.refetch(), alerts.refetch()]);
  };
  if (page.status === "error") {
    return (
      <main className="ledger">
        <State
          kind="error"
          action={<Button onClick={refetchAll}>Retry</Button>}
        >
          {props.errorText}
        </State>
      </main>
    );
  }
  const reconciled = `Last reconciled ${age(summaryData?.lastReconciledAt ?? null)}`;
  return (
    <main className="ledger">
      <title>{props.documentTitle}</title>
      <StaleNotice errors={page.status === "degraded" ? page.errors : []} />
      <PageHeading
        title={props.heading}
        meta={
          props.context === undefined
            ? reconciled
            : `${props.context} · ${reconciled}`
        }
      >
        {props.headerActionsPrefix}
        <Button aria-label={props.refreshAriaLabel} onClick={refetchAll}>
          <RefreshCwIcon aria-hidden="true" /> Refresh
        </Button>
      </PageHeading>
      <section className="ledger-figures" aria-label={props.summaryAriaLabel}>
        <FigureStrip figures={props.summaryCards(summaryData)} />
      </section>
      <section className="ledger-list" aria-label={`${props.heading} list`}>
        <div className="ui-toolbar ledger-toolbar">
          {props.renderFilterPrefix(params, searchValue, update)}
          <ToolbarSelect label="State">
            {(control) => (
              <select
                {...control}
                value={params.state ?? "open"}
                onChange={(event) => {
                  update("state", event.currentTarget.value);
                }}
              >
                {LifecycleStateSchema.options.map((value) => (
                  <option key={value}>{value}</option>
                ))}
              </select>
            )}
          </ToolbarSelect>
          {props.renderFilterSuffix?.(params, items, update)}
        </div>
        {input.success ? (
          alertsValue.status === "loading" ? (
            <State kind="loading">{props.loadingText}</State>
          ) : (
            <>
              {props.renderTable(items, params)}
              {alerts.hasNextPage ? (
                <div className="ui-section-foot">
                  <Button
                    disabled={alerts.isFetchingNextPage}
                    onClick={() => {
                      void alerts.fetchNextPage();
                    }}
                    type="button"
                  >
                    {alerts.isFetchingNextPage ? loadingMoreText : loadMoreText}
                  </Button>
                </div>
              ) : null}
            </>
          )
        ) : (
          <State kind="error">{invalidFiltersText}</State>
        )}
      </section>
    </main>
  );
}
