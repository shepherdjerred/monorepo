import {
  Button,
  Chip,
  DataTable,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useMemo } from "react";

import { age } from "#client/time.ts";
import { billingModeLabel, formatInt } from "#modules/llm/presentation.ts";
import type { TraceArchiveRow } from "#modules/llm/schema.ts";
import {
  formatTraceCost,
  recordedTraceCostUsd,
} from "#modules/llm/trace-cost.ts";
import { formatTokens } from "#modules/llm/workbench/format.ts";
import { ProviderDot, ShareBar } from "#modules/llm/workbench/micro-bars.tsx";
import { traceSelection, useWorkbench } from "#modules/llm/workbench/search.ts";

function traceRowKey(row: TraceArchiveRow): string {
  return traceSelection(row.trace_id, row.span_id);
}

function traceColumns(options: {
  readonly maxTokens: number;
  readonly maxCost: number;
  readonly open: (key: string) => void;
}): readonly DataTableColumn<TraceArchiveRow>[] {
  return [
    {
      key: "trace",
      header: "Request",
      sortValue: (row) => row.started_at,
      render: (row) => (
        <span className="llm-entity" data-name="">
          <button
            type="button"
            className="llm-row-btn ui-row-link"
            onClick={() => {
              options.open(traceRowKey(row));
            }}
          >
            {row.caller}
          </button>
          <small>{`${row.host} · ${age(row.started_at)} · ${row.trace_id.slice(0, 12)}`}</small>
        </span>
      ),
    },
    {
      key: "model",
      header: "Model",
      sortValue: (row) => row.model,
      render: (row) => (
        <span className="llm-entity">
          <span>
            <ProviderDot provider={row.provider} />
            {row.model}
          </span>
          <small>{billingModeLabel(row.billing_mode)}</small>
        </span>
      ),
    },
    {
      key: "tokens",
      header: "Tokens",
      sortValue: (row) => row.input_tokens + row.output_tokens,
      render: (row) => (
        <ShareBar
          value={row.input_tokens + row.output_tokens}
          max={options.maxTokens}
          figure={`${formatTokens(row.input_tokens)} in`}
          aside={`${formatTokens(row.output_tokens)} out`}
        />
      ),
    },
    {
      key: "cost",
      header: "Cost",
      sortValue: recordedTraceCostUsd,
      render: (row) => (
        <ShareBar
          value={recordedTraceCostUsd(row)}
          max={options.maxCost}
          figure={formatTraceCost(row)}
          provider={row.provider}
        />
      ),
    },
    {
      key: "status",
      header: "HTTP",
      align: "right",
      sortValue: (row) => row.status_code,
      render: (row) => (
        <Chip severity={row.status_code >= 400 ? "error" : "ok"}>
          {String(row.status_code)}
        </Chip>
      ),
    },
  ];
}

export function FlatTraces({
  traces,
  hasMore,
  isLoadingMore,
  onLoadMore,
}: {
  readonly traces: readonly TraceArchiveRow[];
  readonly hasMore: boolean;
  readonly isLoadingMore: boolean;
  readonly onLoadMore: () => void;
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const open = (key: string): void => {
    update({ selected: key, traceId: undefined, turn: undefined });
  };
  const limits = useMemo(
    () => ({
      maxTokens: Math.max(
        1,
        ...traces.map((row) => row.input_tokens + row.output_tokens),
      ),
      maxCost: Math.max(
        0,
        ...traces.map((row) => recordedTraceCostUsd(row) ?? 0),
      ),
    }),
    [traces],
  );
  return (
    <>
      <DataTable
        caption="Archived requests"
        hideCaption
        stack
        rows={traces}
        rowKey={traceRowKey}
        columns={traceColumns({ ...limits, open })}
        initialCap={traces.length}
        currentRowKey={search.selected}
        onCurrentRowChange={open}
        keyboardNavigation
        searchText={(row) =>
          `${row.caller} ${row.host} ${row.model} ${row.trace_id} ${row.session_id ?? ""}`
        }
        searchPlaceholder="Search loaded requests"
        emptyMessage="No archived requests match this slice."
      />
      <div className="llm-more">
        <span className="llm-muted">
          {`${formatInt(traces.length)} loaded${hasMore ? "" : ", none older in this range"}`}
        </span>
        {hasMore ? (
          <Button disabled={isLoadingMore} onClick={onLoadMore}>
            {isLoadingMore ? "Loading…" : "Load older"}
          </Button>
        ) : null}
      </div>
    </>
  );
}
