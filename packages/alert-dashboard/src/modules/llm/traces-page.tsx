import { useRouteSearch } from "@shepherdjerred/console-client";
import {
  Button,
  Chip,
  SearchField,
  Section,
  Select,
  State,
  Tabs,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { useMemo, useState } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";

import { llmTracesQuery, llmTracesSearch } from "./api.ts";
import {
  DirectTracePayloadInspector,
  TracePayloadInspector,
} from "./direct-trace-inspector.tsx";
import { LlmConsoleShell } from "./layout.tsx";
import {
  TRACE_MODE_FILTER_OPTIONS,
  TRACE_PROVIDER_FILTER_OPTIONS,
  billingModeLabel,
  formatInt,
  type TraceModeFilter,
} from "./presentation.ts";
import {
  ProviderSchema,
  type Provider,
  type TraceArchiveRow,
} from "./schema.ts";
import { formatTraceCost } from "./trace-cost.ts";

function traceKey(row: TraceArchiveRow): string {
  return `${row.trace_id}:${row.span_id}`;
}

function TraceStreamItem({
  row,
  isSelected,
  onSelect,
}: {
  readonly row: TraceArchiveRow;
  readonly isSelected: boolean;
  readonly onSelect: () => void;
}): React.JSX.Element {
  return (
    <button
      type="button"
      className="llm-trace-item"
      data-selected={isSelected ? "true" : "false"}
      aria-pressed={isSelected}
      onClick={onSelect}
    >
      <div className="llm-trace-item-head">
        <strong>{row.caller}</strong>
        <div className="ui-chips">
          <Chip severity={row.billing_mode === "subscription" ? "info" : "ok"}>
            {billingModeLabel(row.billing_mode)}
          </Chip>
          <Chip severity={row.status_code >= 400 ? "error" : "ok"}>
            {String(row.status_code)}
          </Chip>
        </div>
      </div>
      <span className="ui-mono">{`${row.provider}/${row.model}`}</span>
      <div className="llm-trace-item-meta">
        <span>{`${row.host} · ${age(row.started_at)}`}</span>
        <span className="llm-num">
          {`${formatInt(row.input_tokens + row.output_tokens)} tok · ${formatTraceCost(row)}`}
        </span>
      </div>
    </button>
  );
}

export function LlmTracesPage(): React.JSX.Element {
  const { traceId: routeTraceId } = useRouteSearch(llmTracesSearch);
  const [modeFilter, setModeFilter] = useState<TraceModeFilter>("all");
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [callerSearch, setCallerSearch] = useState<string>("");
  const [selection, setSelection] = useState<{
    readonly routeTraceId: string | undefined;
    readonly key: string;
  } | null>(null);
  const selectedKey =
    selection !== null && selection.routeTraceId === routeTraceId
      ? selection.key
      : null;

  const parsedProvider: Provider | null = useMemo(() => {
    if (providerFilter === "all") return null;
    const parsed = ProviderSchema.safeParse(providerFilter);
    return parsed.success ? parsed.data : null;
  }, [providerFilter]);

  const tracesQuery = useQuery(
    llmTracesQuery({
      limit: 200,
      ...(modeFilter === "all" ? {} : { billing_mode: modeFilter }),
      ...(parsedProvider === null ? {} : { provider: parsedProvider }),
    }),
  );
  const loadedTraces = Loaded.fromQuery(tracesQuery, ["traces"]);

  return (
    <LlmConsoleShell title="Traces & Trajectories" currentPath="/llm/traces">
      <Section title="Split-Pane Trace & Trajectory Inspector">
        <div className="llm-toolbar">
          <Tabs
            label="Billing mode filter"
            options={TRACE_MODE_FILTER_OPTIONS}
            value={modeFilter}
            onChange={setModeFilter}
          />
          <Select
            label="Filter by provider"
            value={providerFilter}
            onValueChange={setProviderFilter}
            options={TRACE_PROVIDER_FILTER_OPTIONS}
          />
          <SearchField
            label="Filter loaded traces by caller, model, trace id…"
            placeholder="Filter loaded traces by caller, model, trace id…"
            value={callerSearch}
            onChange={(event) => {
              setCallerSearch(event.currentTarget.value);
            }}
          />
        </div>

        <LoadingBlock
          values={{ traces: loadedTraces }}
          fallback={<State kind="loading">Loading traces…</State>}
          renderError={(errors) => (
            <State
              kind="error"
              action={
                <Button
                  onClick={() => {
                    void tracesQuery.refetch();
                  }}
                >
                  Retry
                </Button>
              }
            >
              {`Unable to load traces: ${Loaded.messageOf(errors[0].error)}`}
            </State>
          )}
        >
          {({ traces }, meta) => {
            const needle = callerSearch.trim().toLowerCase();
            const filtered = traces.filter((row) => {
              if (needle === "") return true;
              const haystack =
                `${row.caller} ${row.host} ${row.provider} ${row.model} ${row.trace_id} ${row.session_id ?? ""}`.toLowerCase();
              return haystack.includes(needle);
            });

            const matchedRouteTrace =
              routeTraceId === undefined
                ? undefined
                : filtered.find(
                    (row) =>
                      row.trace_id.toLowerCase() === routeTraceId.toLowerCase(),
                  );

            const activeTrace =
              selectedKey === null
                ? routeTraceId === undefined
                  ? (filtered[0] ?? null)
                  : (matchedRouteTrace ?? null)
                : (filtered.find((row) => traceKey(row) === selectedKey) ??
                  null);

            const directLookupTraceId =
              selectedKey === null &&
              routeTraceId !== undefined &&
              matchedRouteTrace === undefined
                ? routeTraceId
                : null;

            return (
              <>
                <StaleNotice errors={meta.errors} label="Traces" />
                {directLookupTraceId === null && filtered.length === 0 ? (
                  <State kind="empty">
                    No traces match the selected filters.
                  </State>
                ) : (
                  <div className="llm-split">
                    <div
                      className="llm-split-list"
                      role="region"
                      aria-label="Trace stream"
                    >
                      {filtered.length === 0 ? (
                        <State kind="empty">
                          No traces match the selected filters.
                        </State>
                      ) : (
                        filtered.map((row) => {
                          const key = traceKey(row);
                          const isSelected =
                            activeTrace !== null &&
                            traceKey(activeTrace) === key;
                          return (
                            <TraceStreamItem
                              key={key}
                              row={row}
                              isSelected={isSelected}
                              onSelect={() => {
                                setSelection({ routeTraceId, key });
                              }}
                            />
                          );
                        })
                      )}
                    </div>

                    <div
                      className="llm-split-detail"
                      role="region"
                      aria-label="Selected trace details"
                    >
                      {directLookupTraceId === null ? (
                        activeTrace === null ? (
                          <State kind="empty">
                            Select a trace to inspect its trajectory and
                            redacted payload.
                          </State>
                        ) : (
                          <TracePayloadInspector
                            key={traceKey(activeTrace)}
                            trace={activeTrace}
                          />
                        )
                      ) : (
                        <DirectTracePayloadInspector
                          key={directLookupTraceId}
                          traceId={directLookupTraceId}
                        />
                      )}
                    </div>
                  </div>
                )}
              </>
            );
          }}
        </LoadingBlock>
      </Section>
    </LlmConsoleShell>
  );
}
