import {
  Button,
  Chip,
  SearchField,
  Section,
  Select,
  Sheet,
  State,
  Tabs,
} from "@shepherdjerred/console-ui";
import { Loaded } from "@shepherdjerred/loaded";
import { LoadingBlock } from "@shepherdjerred/loaded/react.tsx";
import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { useMemo, useState } from "react";

import { StaleNotice } from "#client/stale-notice.tsx";
import { age } from "#client/time.ts";

import { llmTracesQuery } from "./api.ts";
import { LlmConsoleShell, TracePayloadInspector } from "./layout.tsx";
import {
  QuotaStripSection,
  TelemetryAndPolicyRow,
} from "./overview-sections.tsx";
import {
  TRACE_MODE_FILTER_OPTIONS,
  TRACE_PROVIDER_FILTER_OPTIONS,
  billingModeLabel,
  formatInt,
  formatUsd,
  type TraceModeFilter,
} from "./presentation.ts";
import {
  ProviderSchema,
  type Provider,
  type TraceArchiveRow,
} from "./schema.ts";

function UnifiedTraceStreamSection({
  onSelectTrace,
}: {
  readonly onSelectTrace: (trace: TraceArchiveRow) => void;
}) {
  const [modeFilter, setModeFilter] = useState<TraceModeFilter>("all");
  const [providerFilter, setProviderFilter] = useState<string>("all");
  const [searchText, setSearchText] = useState<string>("");

  const tracesQuery = useQuery(llmTracesQuery({ limit: 100 }));
  const tracesLoaded = Loaded.fromQuery(tracesQuery, ["traces"]);

  const parsedProvider: Provider | null = useMemo(() => {
    if (providerFilter === "all") return null;
    const parsed = ProviderSchema.safeParse(providerFilter);
    return parsed.success ? parsed.data : null;
  }, [providerFilter]);

  return (
    <Section
      title="Unified API + Subscription Trace Stream"
      actions={
        <Link className="ui-chip" data-kind="tag" to="/llm/traces">
          Full Split-Pane Inspector
        </Link>
      }
    >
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
          label="Search caller, model, or host"
          placeholder="Filter caller, model, host…"
          value={searchText}
          onChange={(event) => {
            setSearchText(event.currentTarget.value);
          }}
        />
      </div>

      <LoadingBlock
        values={{ traces: tracesLoaded }}
        fallback={<State kind="loading">Loading trace stream…</State>}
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
            {`Unable to load trace stream: ${Loaded.messageOf(errors[0].error)}`}
          </State>
        )}
      >
        {({ traces }, meta) => {
          const queryLower = searchText.trim().toLowerCase();
          const filtered = traces.filter((row) => {
            if (modeFilter !== "all" && row.billing_mode !== modeFilter) {
              return false;
            }
            if (parsedProvider !== null && row.provider !== parsedProvider) {
              return false;
            }
            if (queryLower !== "") {
              const haystack =
                `${row.caller} ${row.host} ${row.provider} ${row.model} ${row.trace_id}`.toLowerCase();
              return haystack.includes(queryLower);
            }
            return true;
          });

          return (
            <>
              <StaleNotice errors={meta.errors} label="Trace stream" />
              {filtered.length === 0 ? (
                <State kind="empty">No traces match the current filters.</State>
              ) : (
                <div className="llm-table-scroll">
                  <table className="ui-table" aria-label="Unified LLM traces">
                    <thead>
                      <tr>
                        <th scope="col">Time</th>
                        <th scope="col">Mode</th>
                        <th scope="col">Caller</th>
                        <th scope="col">Host</th>
                        <th scope="col">Provider / Model</th>
                        <th scope="col" className="ui-num">
                          Tokens (In / Out)
                        </th>
                        <th scope="col" className="ui-num">
                          Cost
                        </th>
                        <th scope="col" className="ui-num">
                          Status
                        </th>
                        <th scope="col">Inspect</th>
                      </tr>
                    </thead>
                    <tbody>
                      {filtered.map((row) => (
                        <tr
                          key={`${row.trace_id}-${row.span_id}`}
                          className="llm-trace-row"
                        >
                          <td className="llm-num">{age(row.started_at)}</td>
                          <td>
                            <Chip
                              severity={
                                row.billing_mode === "subscription"
                                  ? "info"
                                  : "ok"
                              }
                            >
                              {billingModeLabel(row.billing_mode)}
                            </Chip>
                          </td>
                          <th scope="row">
                            <button
                              type="button"
                              className="llm-row-btn"
                              onClick={() => {
                                onSelectTrace(row);
                              }}
                            >
                              {row.caller}
                            </button>
                          </th>
                          <td>{row.host}</td>
                          <td className="ui-mono">
                            {`${row.provider}/${row.model}`}
                          </td>
                          <td className="ui-num">
                            {`${formatInt(row.input_tokens)} / ${formatInt(row.output_tokens)}`}
                          </td>
                          <td className="ui-num">
                            {row.billing_mode === "subscription"
                              ? "$0.00"
                              : formatUsd(row.cost_usd)}
                          </td>
                          <td className="ui-num">
                            <Chip
                              severity={row.status_code >= 400 ? "error" : "ok"}
                            >
                              {String(row.status_code)}
                            </Chip>
                          </td>
                          <td>
                            <Button
                              onClick={() => {
                                onSelectTrace(row);
                              }}
                            >
                              Payload
                            </Button>
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </>
          );
        }}
      </LoadingBlock>
    </Section>
  );
}

export function LlmOverviewPage(): React.JSX.Element {
  const [selectedTrace, setSelectedTrace] = useState<TraceArchiveRow | null>(
    null,
  );

  return (
    <LlmConsoleShell title="LLM Console" currentPath="/llm">
      <QuotaStripSection />
      <TelemetryAndPolicyRow />
      <UnifiedTraceStreamSection onSelectTrace={setSelectedTrace} />

      <Sheet
        open={selectedTrace !== null}
        onOpenChange={(open) => {
          if (!open) {
            setSelectedTrace(null);
          }
        }}
        side="right"
        size="lg"
        title={
          selectedTrace === null
            ? "Trace Inspector"
            : `${selectedTrace.caller} · ${selectedTrace.provider}/${selectedTrace.model}`
        }
        {...(selectedTrace === null
          ? {}
          : {
              description: `Trace ${selectedTrace.trace_id} on ${selectedTrace.host}`,
            })}
      >
        {selectedTrace === null ? null : (
          <TracePayloadInspector trace={selectedTrace} />
        )}
      </Sheet>
    </LlmConsoleShell>
  );
}
