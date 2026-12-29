import {
  Button,
  CopyButton,
  Field,
  type FieldControlProps,
  type Figure,
  FigureStrip,
  Kbd,
  SearchField,
  State,
  useSearchShortcut,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { skipToken, useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { RefreshCwIcon, XIcon } from "lucide-react";
import {
  useRouteSearch,
  useSearchUpdate,
} from "@shepherdjerred/console-client";
import { useRef, useState, type RefObject } from "react";

import { AlertTable } from "./alert-table.tsx";
import {
  alertsListCommand,
  filterWatchdogAlerts,
  hasActiveAlertFilters,
  scopedAlertInput,
  watchdogToggleLabel,
} from "./alerts/silence-command.ts";
import { PageHeading } from "./ops/ops-ui.tsx";
import { alertsSearch, type AlertsSearch } from "./routes/search.ts";
import { StaleNotice } from "./stale-notice.tsx";
import { age } from "./time.ts";
import { useTRPC } from "./trpc.ts";
import {
  LifecycleStateSchema,
  SeveritySchema,
  SuppressionStateSchema,
  type AlertView,
  type Summary,
} from "#shared/schema";

export function SearchBox(p: {
  readonly initialValue: string;
  readonly srLabel: string;
  readonly placeholder: string;
  readonly inputRef?: RefObject<HTMLInputElement | null>;
  readonly onCommit: (value: string) => void;
}): React.JSX.Element {
  const [draft, setDraft] = useState<string | null>(null);
  return (
    <SearchField
      ref={p.inputRef}
      label={p.srLabel}
      value={draft ?? p.initialValue}
      onChange={(e) => {
        setDraft(e.currentTarget.value);
      }}
      onKeyDown={(e) => {
        if (e.key === "Enter") p.onCommit(e.currentTarget.value);
        else if (e.key === "Escape") e.currentTarget.blur();
      }}
      placeholder={p.placeholder}
    />
  );
}

export function SuppressionSelect(p: {
  readonly control: FieldControlProps;
  readonly params: AlertsSearch;
  readonly update: (key: keyof AlertsSearch, value: string) => void;
}): React.JSX.Element {
  const s = p.params.suppression;
  return (
    <select
      {...p.control}
      value={s === undefined || s === "none" ? "" : s}
      onChange={(e) => {
        p.update("suppression", e.currentTarget.value);
      }}
    >
      <option value="">Active (unsuppressed)</option>
      <option value="all">All</option>
      {SuppressionStateSchema.options
        .filter((v) => v !== "none")
        .map((v) => (
          <option key={v} value={v}>
            {v}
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
    searchRef: RefObject<HTMLInputElement | null>,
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
    emptyAction: React.ReactNode,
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
      renderFilterPrefix={(params, searchValue, update, searchRef) => (
        <>
          <SearchBox
            key={searchValue}
            initialValue={searchValue}
            inputRef={searchRef}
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
        const { watchdogCount, showWatchdog, forcedByFilter } =
          filterWatchdogAlerts(items, params);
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
      renderTable={(items, params, emptyAction) => {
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
            emptyAction={emptyAction}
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

export function ToolbarSelect(p: {
  readonly label: string;
  readonly children: (control: FieldControlProps) => React.ReactNode;
}): React.JSX.Element {
  return (
    <Field label={p.label} layout="inline">
      {(control) =>
        p.children({
          ...control,
          className: `${control.className} toolbar-control`,
        })
      }
    </Field>
  );
}

function ScopedAlertListBody(p: {
  readonly invalid: boolean;
  readonly loading: boolean;
  readonly props: ScopedAlertPageProps;
  readonly items: readonly AlertView[];
  readonly params: AlertsSearch;
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly onLoadMore: () => void;
  readonly resetAction: React.ReactNode;
}): React.JSX.Element {
  if (p.invalid)
    return (
      <State kind="error" action={p.resetAction}>
        {p.props.invalidFiltersText}
      </State>
    );
  if (p.loading) return <State kind="loading">{p.props.loadingText}</State>;
  return (
    <>
      {p.props.renderTable(p.items, p.params, p.resetAction)}
      {p.hasNextPage ? (
        <div className="ui-section-foot">
          <Button
            disabled={p.isFetchingNextPage}
            onClick={p.onLoadMore}
            type="button"
          >
            {p.isFetchingNextPage
              ? p.props.loadingMoreText
              : p.props.loadMoreText}
          </Button>
        </div>
      ) : null}
      {p.items.length > 0 ? (
        <p className="ledger-kbd-hint" aria-hidden="true">
          <Kbd>/</Kbd> search · <Kbd>j</Kbd>/<Kbd>k</Kbd> navigate ·{" "}
          <Kbd>Enter</Kbd> open · <Kbd>?</Kbd> shortcuts
        </p>
      ) : null}
    </>
  );
}

export function ScopedAlertPage(
  props: ScopedAlertPageProps,
): React.JSX.Element {
  const trpc = useTRPC();
  const params = useRouteSearch(alertsSearch);
  const updateSearch = useSearchUpdate();
  const searchRef = useRef<HTMLInputElement | null>(null);
  useSearchShortcut(searchRef);
  const input = scopedAlertInput(params, props.scope);
  const summary = useQuery(
    trpc.summary.get.queryOptions({ scope: props.scope }),
  );
  const alerts = useInfiniteQuery(
    trpc.alerts.list.infiniteQueryOptions(
      input.success ? input.data : skipToken,
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const summaryValue = Loaded.fromQuery(summary, ["summary"]);
  const alertsValue = Loaded.fromQuery(alerts, ["alerts"]);
  const page = Loaded.all({ summary: summaryValue, alerts: alertsValue });
  const summaryData = Loaded.getOrElse(summaryValue, undefined);
  const items =
    Loaded.getOrElse(alertsValue, undefined)?.pages.flatMap((e) => e.items) ??
    [];
  const update = (key: keyof AlertsSearch, value: string): void => {
    updateSearch({ [key]: value === "" ? undefined : value });
  };
  const refetchAll = (): void => {
    void Promise.all([summary.refetch(), alerts.refetch()]);
  };
  if (page.status === "error") {
    return (
      <main className="ledger">
        <title>{props.documentTitle}</title>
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
  const resetAction = hasActiveAlertFilters(params) ? (
    <Button
      type="button"
      onClick={() => {
        updateSearch({
          q: undefined,
          severity: undefined,
          suppression: undefined,
          state: undefined,
          watchdog: undefined,
        });
      }}
    >
      <XIcon aria-hidden="true" /> Reset filters
    </Button>
  ) : null;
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
        <CopyButton
          text={alertsListCommand(props.scope, params)}
          label="Copy CLI"
          variant="text"
        />
        <Button aria-label={props.refreshAriaLabel} onClick={refetchAll}>
          <RefreshCwIcon aria-hidden="true" /> Refresh
        </Button>
      </PageHeading>
      <section className="ledger-figures" aria-label={props.summaryAriaLabel}>
        <FigureStrip figures={props.summaryCards(summaryData)} />
      </section>
      <section className="ledger-list" aria-label={`${props.heading} list`}>
        <div className="ui-toolbar ledger-toolbar">
          {props.renderFilterPrefix(params, params.q ?? "", update, searchRef)}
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
          {resetAction}
          {props.renderFilterSuffix?.(params, items, update)}
        </div>
        <ScopedAlertListBody
          invalid={!input.success}
          loading={alertsValue.status === "loading"}
          props={props}
          items={items}
          params={params}
          hasNextPage={alerts.hasNextPage}
          isFetchingNextPage={alerts.isFetchingNextPage}
          onLoadMore={() => {
            void alerts.fetchNextPage();
          }}
          resetAction={resetAction}
        />
      </section>
    </main>
  );
}
