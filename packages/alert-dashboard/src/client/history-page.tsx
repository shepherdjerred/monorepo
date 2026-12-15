import { Button, State } from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { skipToken, useInfiniteQuery } from "@tanstack/react-query";
import {
  RouterLink,
  useRouteSearch,
  useSearchUpdate,
  type SearchPatch,
} from "@shepherdjerred/console-client";

import { StaleNotice } from "./stale-notice.tsx";
import { formatInstant } from "./time.ts";
import { useTRPC } from "./trpc.ts";
import { ToolbarSelect } from "./dashboard-page.tsx";
import {
  AlertEventTypeSchema,
  EventListInputSchema,
  SeveritySchema,
} from "#shared/schema";
import { AlertSeverity, LEDGER_TONE } from "./ledger-severity.tsx";
import { PageHeading } from "./ops/ops-ui.tsx";
import { historySearch, type HistorySearch } from "./routes/search.ts";

const SCOPE_OPTIONS = [
  ["ops", "Ops"],
  ["house", "House"],
  ["all", "All"],
] as const;

export const HISTORY_FILTER_KEYS = [
  "type",
  "severity",
  "from",
  "to",
  "alertname",
  "namespace",
] as const;

function nonEmptyParam(
  params: HistorySearch,
  key: keyof HistorySearch,
): string | undefined {
  const value = params[key];
  return value === undefined || value === "" ? undefined : value;
}

export function hasActiveHistoryFilters(params: HistorySearch): boolean {
  return HISTORY_FILTER_KEYS.some(
    (key) => nonEmptyParam(params, key) !== undefined,
  );
}

/** The search change that clears every filter; the scope stays. */
export function clearHistoryFilterParams(): SearchPatch {
  return Object.fromEntries(HISTORY_FILTER_KEYS.map((key) => [key, undefined]));
}

export function historyInput(params: HistorySearch) {
  const rawScope = params.scope;
  return EventListInputSchema.safeParse({
    limit: 100,
    scope: rawScope === undefined || rawScope === "" ? "ops" : rawScope,
    type: nonEmptyParam(params, "type"),
    severity: nonEmptyParam(params, "severity"),
    from: nonEmptyParam(params, "from"),
    to: nonEmptyParam(params, "to"),
    alertname: nonEmptyParam(params, "alertname"),
    namespace: nonEmptyParam(params, "namespace"),
  });
}

function scopeHref(params: HistorySearch, scope: string): string {
  const next = new URLSearchParams();
  for (const [key, value] of Object.entries({ ...params, scope })) {
    if (value !== undefined) next.set(key, value);
  }
  return `/history?${next.toString()}`;
}

export function HistoryFilters({
  params,
  onUpdate,
  onClear,
}: {
  readonly params: HistorySearch;
  readonly onUpdate: (key: keyof HistorySearch, value: string) => void;
  readonly onClear: () => void;
}): React.JSX.Element {
  const filtered = hasActiveHistoryFilters(params);
  return (
    <div className="ui-toolbar ledger-toolbar history-filters">
      <ToolbarSelect label="Event">
        {(control) => (
          <select
            {...control}
            value={params.type ?? ""}
            onChange={(event) => {
              onUpdate("type", event.currentTarget.value);
            }}
          >
            <option value="">All</option>
            {AlertEventTypeSchema.options.map((value) => (
              <option key={value} value={value}>
                {value.replaceAll("_", " ")}
              </option>
            ))}
          </select>
        )}
      </ToolbarSelect>
      <ToolbarSelect label="Severity">
        {(control) => (
          <select
            {...control}
            value={params.severity ?? ""}
            onChange={(event) => {
              onUpdate("severity", event.currentTarget.value);
            }}
          >
            <option value="">All</option>
            {SeveritySchema.options.map((value) => (
              <option key={value} value={value}>
                {value}
              </option>
            ))}
          </select>
        )}
      </ToolbarSelect>
      <ToolbarSelect label="From">
        {(control) => (
          <input
            {...control}
            className={`${control.className} history-instant`}
            defaultValue={params.from ?? ""}
            key={`from-${params.from ?? ""}`}
            onBlur={(event) => {
              onUpdate("from", event.currentTarget.value);
            }}
            placeholder="2026-08-03T00:00:00Z"
          />
        )}
      </ToolbarSelect>
      <ToolbarSelect label="To">
        {(control) => (
          <input
            {...control}
            className={`${control.className} history-instant`}
            defaultValue={params.to ?? ""}
            key={`to-${params.to ?? ""}`}
            onBlur={(event) => {
              onUpdate("to", event.currentTarget.value);
            }}
            placeholder="2026-08-10T00:00:00Z"
          />
        )}
      </ToolbarSelect>
      <ToolbarSelect label="Alert name">
        {(control) => (
          <input
            {...control}
            className={`${control.className} history-text`}
            value={params.alertname ?? ""}
            onChange={(event) => {
              onUpdate("alertname", event.currentTarget.value);
            }}
          />
        )}
      </ToolbarSelect>
      <ToolbarSelect label="Namespace">
        {(control) => (
          <input
            {...control}
            className={`${control.className} history-text`}
            value={params.namespace ?? ""}
            onChange={(event) => {
              onUpdate("namespace", event.currentTarget.value);
            }}
          />
        )}
      </ToolbarSelect>
      {filtered ? (
        <Button className="filter-action" onClick={onClear} type="button">
          Clear filters
        </Button>
      ) : null}
    </div>
  );
}

type HistoryEventItem = {
  readonly id: string;
  readonly occurredAt: string;
  readonly type: string;
  readonly occurrenceId: string;
  readonly alert: {
    readonly severity: keyof typeof LEDGER_TONE;
    readonly alertname: string;
    readonly summary: string;
  };
};

function HistoryEventsTable({
  eventItems,
  hasNextPage,
  isFetchingNextPage,
  onFetchNextPage,
}: {
  readonly eventItems: readonly HistoryEventItem[];
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly onFetchNextPage: () => void;
}): React.JSX.Element {
  return (
    <>
      <div className="ledger-table-wrap">
        <table className="ui-table ledger-table" aria-label="Events">
          <thead>
            <tr>
              <th scope="col">When</th>
              <th scope="col">Severity</th>
              <th scope="col">Event</th>
              <th scope="col">Alert</th>
              <th scope="col">Summary</th>
            </tr>
          </thead>
          <tbody>
            {eventItems.map((event) => (
              <tr
                key={event.id}
                className="history-event"
                data-sev={LEDGER_TONE[event.alert.severity]}
              >
                <td className="mono" data-label="When">
                  <time dateTime={event.occurredAt}>
                    {formatInstant(event.occurredAt)}
                  </time>
                </td>
                <td data-label="Severity">
                  <AlertSeverity severity={event.alert.severity} />
                </td>
                <td data-label="Event">{event.type.replaceAll("_", " ")}</td>
                <th scope="row" data-label="Alert" data-wrap>
                  <RouterLink href={`/alerts/${event.occurrenceId}`}>
                    {event.alert.alertname}
                  </RouterLink>
                </th>
                <td className="history-summary" data-wrap data-label="Summary">
                  {event.alert.summary}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {hasNextPage ? (
        <div className="ui-section-foot">
          <Button
            disabled={isFetchingNextPage}
            onClick={onFetchNextPage}
            type="button"
          >
            {isFetchingNextPage ? "Loading older events…" : "Load older events"}
          </Button>
        </div>
      ) : null}
    </>
  );
}

function HistoryResults({
  inputValid,
  status,
  eventItems,
  hasNextPage,
  isFetchingNextPage,
  onFetchNextPage,
}: {
  readonly inputValid: boolean;
  readonly status: "loading" | "error" | "done" | "degraded";
  readonly eventItems: readonly HistoryEventItem[];
  readonly hasNextPage: boolean;
  readonly isFetchingNextPage: boolean;
  readonly onFetchNextPage: () => void;
}): React.JSX.Element {
  if (!inputValid) {
    return <State kind="error">Invalid history filters.</State>;
  }
  if (status === "error") {
    return <State kind="error">History is unavailable.</State>;
  }
  if (status === "loading") {
    return <State kind="loading">Loading history…</State>;
  }
  if (eventItems.length === 0) {
    return <State kind="empty">No lifecycle events match this range.</State>;
  }
  return (
    <HistoryEventsTable
      eventItems={eventItems}
      hasNextPage={hasNextPage}
      isFetchingNextPage={isFetchingNextPage}
      onFetchNextPage={onFetchNextPage}
    />
  );
}

export function HistoryPage(): React.JSX.Element {
  const trpc = useTRPC();
  const params = useRouteSearch(historySearch);
  const updateSearch = useSearchUpdate();
  const rawScope = params.scope;
  const activeScope =
    rawScope === undefined || rawScope === "" ? "ops" : rawScope;
  const input = historyInput(params);
  const events = useInfiniteQuery(
    trpc.events.list.infiniteQueryOptions(
      input.success ? input.data : skipToken,
      { getNextPageParam: (lastPage) => lastPage.nextCursor },
    ),
  );
  const eventsValue = Loaded.fromQuery(events, ["events"]);
  const eventItems =
    Loaded.getOrElse(eventsValue, undefined)?.pages.flatMap(
      (page) => page.items,
    ) ?? [];
  const update = (key: keyof HistorySearch, value: string): void => {
    updateSearch({ [key]: value === "" ? undefined : value });
  };
  return (
    <main className="ledger">
      <title>History · Hub</title>
      <StaleNotice
        errors={eventsValue.status === "degraded" ? eventsValue.errors : []}
      />
      <PageHeading
        title="History"
        meta="Opening, resolution, suppression and reconciliation events"
      />
      <section className="ledger-list" aria-label="History list">
        <nav className="scope-switch" aria-label="History scope">
          {SCOPE_OPTIONS.map(([scope, label]) => (
            <RouterLink
              key={scope}
              href={scopeHref(params, scope)}
              aria-current={activeScope === scope ? "page" : undefined}
            >
              {label}
            </RouterLink>
          ))}
        </nav>
        <HistoryFilters
          onClear={() => {
            updateSearch(clearHistoryFilterParams());
          }}
          onUpdate={update}
          params={params}
        />
        <HistoryResults
          inputValid={input.success}
          status={eventsValue.status}
          eventItems={eventItems}
          hasNextPage={events.hasNextPage}
          isFetchingNextPage={events.isFetchingNextPage}
          onFetchNextPage={() => {
            void events.fetchNextPage();
          }}
        />
      </section>
    </main>
  );
}
