import { Switch, Tabs } from "@shepherdjerred/console-ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { LlmConsoleShell } from "./layout.tsx";
import { formatInt } from "./presentation.ts";
import {
  facetsQuery,
  sessionsQuery,
  SESSIONS_LIMIT,
  tracePagesQuery,
} from "./reports/api.ts";
import { FlatTraces } from "./traces/flat-traces.tsx";
import { SessionInspector } from "./traces/session-inspector.tsx";
import { SessionsTable } from "./traces/sessions-table.tsx";
import { TraceInspector } from "./traces/trace-inspector.tsx";
import { Panel } from "./workbench/panel.tsx";
import { isNotAvailable, ReportBlock } from "./workbench/report-block.tsx";
import {
  applicableFilters,
  parseSelection,
  TOTALS_FILTERS,
  TRACE_FILTERS,
  useWorkbench,
  type FilterKey,
  type Filters,
  type Selection,
  type TraceView,
} from "./workbench/search.ts";
import { SliceStrip } from "./workbench/slice-strip.tsx";

/** What a gateway from before the facets can filter traces by. */
const OLD_TRACE_FILTERS: ReadonlySet<FilterKey> = new Set([
  "billingMode",
  "provider",
  "caller",
]);

const VIEWS: readonly { readonly value: TraceView; readonly label: string }[] =
  [
    { value: "sessions", label: "Grouped sessions" },
    { value: "flat", label: "Flat traces" },
  ];

function LiveTail({
  live,
  onChange,
}: {
  readonly live: boolean;
  readonly onChange: (live: boolean) => void;
}): React.JSX.Element {
  return <Switch label="Live tail" checked={live} onCheckedChange={onChange} />;
}

function Sessions({
  filters,
  live,
}: {
  readonly filters: Filters;
  readonly live: boolean;
}): React.JSX.Element {
  const sessions = useQuery(sessionsQuery(filters, live));
  return (
    <ReportBlock query={sessions} label="Sessions">
      {(rows) => (
        <>
          <SessionsTable sessions={rows} caption="Sessions, newest first" />
          {rows.length === SESSIONS_LIMIT ? (
            <p className="llm-more llm-muted">
              {`Only the newest ${formatInt(SESSIONS_LIMIT)} sessions are loaded. Narrow the range or filters to see others.`}
            </p>
          ) : null}
        </>
      )}
    </ReportBlock>
  );
}

/** Reads the rows already loaded, for the one that is selected. */
function SelectedTrace({
  selection,
  filters,
  onClose,
}: {
  readonly selection: Extract<Selection, { readonly kind: "trace" }>;
  readonly filters: Filters;
  readonly onClose: () => void;
}): React.JSX.Element {
  const { traceId, spanId } = selection;
  const loaded = useInfiniteQuery({
    ...tracePagesQuery(filters, false),
    enabled: false,
  });
  return (
    <TraceInspector
      traceId={traceId}
      row={loaded.data?.pages
        .flatMap((page) => page.rows)
        .find((row) => row.trace_id === traceId && row.span_id === spanId)}
      onClose={onClose}
    />
  );
}

function Requests({
  filters,
  live,
}: {
  readonly filters: Filters;
  readonly live: boolean;
}): React.JSX.Element {
  const traces = useInfiniteQuery(tracePagesQuery(filters, live));
  return (
    <ReportBlock query={traces} label="Requests">
      {({ pages }) => (
        <FlatTraces
          traces={pages.flatMap((page) => page.rows)}
          hasMore={traces.hasNextPage}
          isLoadingMore={traces.isFetchingNextPage}
          onLoadMore={() => {
            void traces.fetchNextPage();
          }}
        />
      )}
    </ReportBlock>
  );
}

/** Another lens's selection, such as a key, means nothing here. */
function trafficSelection(search: Parameters<typeof parseSelection>[0]) {
  const selected = parseSelection(search);
  return selected?.kind === "session" || selected?.kind === "trace"
    ? selected
    : null;
}

export function LlmTracesPage(): React.JSX.Element {
  const [live, setLive] = useState(false);
  const { search, update } = useWorkbench();
  const view = search.view ?? "sessions";
  const facets = useQuery(
    facetsQuery({ range: applicableFilters(search, TOTALS_FILTERS).range }),
  );
  const supported =
    view === "sessions"
      ? TOTALS_FILTERS
      : isNotAvailable(facets.error)
        ? OLD_TRACE_FILTERS
        : TRACE_FILTERS;
  const filters = applicableFilters(search, supported);
  const selection = trafficSelection(search);
  const close = (): void => {
    update({ selected: undefined, turn: undefined, traceId: undefined });
  };
  return (
    <LlmConsoleShell
      title="Traces & Sessions"
      lens="/llm/traces"
      supported={supported}
      inspector={
        selection === null ? null : selection.kind === "session" ? (
          <SessionInspector
            key={selection.key}
            sessionKey={selection.key}
            onClose={close}
          />
        ) : (
          <SelectedTrace
            key={`${selection.traceId}:${selection.spanId ?? ""}`}
            selection={selection}
            filters={filters}
            onClose={close}
          />
        )
      }
    >
      <SliceStrip
        filters={applicableFilters(search, TOTALS_FILTERS)}
        note={
          filters.status === undefined && filters.costBasis === undefined
            ? undefined
            : "These totals cover every status and cost basis. Only the list below is narrowed."
        }
      />
      <Panel
        title={view === "sessions" ? "Sessions" : "Requests"}
        note={live ? "refreshes every 5 seconds" : "newest first"}
        actions={
          <>
            <LiveTail live={live} onChange={setLive} />
            <Tabs
              label="Group requests"
              options={VIEWS}
              value={view}
              onChange={(next) => {
                update({ view: next === "sessions" ? undefined : next });
              }}
            />
          </>
        }
      >
        {view === "sessions" ? (
          <Sessions filters={filters} live={live} />
        ) : (
          <Requests filters={filters} live={live} />
        )}
      </Panel>
    </LlmConsoleShell>
  );
}
