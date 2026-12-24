import { Switch, Tabs } from "@shepherdjerred/console-ui";
import { useInfiniteQuery, useQuery } from "@tanstack/react-query";
import { useState } from "react";

import { LlmConsoleShell } from "./layout.tsx";
import {
  facetsQuery,
  sessionPagesQuery,
  tracePagesQuery,
} from "./reports/api.ts";
import { FlatTraces } from "./traces/flat-traces.tsx";
import { SessionInspector } from "./traces/session-inspector.tsx";
import { SessionsTable } from "./traces/sessions-table.tsx";
import { TraceInspector } from "./traces/trace-inspector.tsx";
import { LoadOlder } from "./workbench/load-older.tsx";
import { Panel } from "./workbench/panel.tsx";
import { isNotAvailable, ReportBlock } from "./workbench/report-block.tsx";
import {
  applicableFilters,
  parseSelection,
  DEFAULT_RANGE,
  isNarrowed,
  TRAFFIC_FILTERS,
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
  const sessions = useInfiniteQuery(sessionPagesQuery(filters, live));
  const matching = isNarrowed(filters);
  return (
    <ReportBlock query={sessions} label="Sessions">
      {({ pages }) => {
        const rows = pages.flatMap((page) => page.rows);
        return (
          <>
            {matching ? (
              <p className="llm-slice-note">
                Turns, tokens and cost count only the turns that match the
                filters. Open a session to see all of it.
              </p>
            ) : null}
            <SessionsTable
              sessions={rows}
              caption="Sessions, newest first"
              matching={matching}
            />
            <LoadOlder query={sessions} loaded={rows.length} />
          </>
        );
      }}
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
        <>
          <FlatTraces traces={pages.flatMap((page) => page.rows)} />
          <LoadOlder
            query={traces}
            loaded={pages.reduce((sum, page) => sum + page.rows.length, 0)}
          />
        </>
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
    facetsQuery({ range: search.range ?? DEFAULT_RANGE }),
  );
  const supported = isNotAvailable(facets.error)
    ? OLD_TRACE_FILTERS
    : TRAFFIC_FILTERS;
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
      <SliceStrip filters={filters} />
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
