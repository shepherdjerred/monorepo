import {
  Chip,
  DataTable,
  State,
  type DataTableColumn,
} from "@shepherdjerred/console-ui";
import { useQuery } from "@tanstack/react-query";
import { useMemo } from "react";

import { age } from "#client/time.ts";
import { formatInt } from "#modules/llm/presentation.ts";
import { sessionTurnsQuery } from "#modules/llm/reports/api.ts";
import type { SessionRow, SessionTurn } from "#modules/llm/reports/schema.ts";
import { formatRecordedUsd } from "#modules/llm/trace-cost.ts";
import {
  formatGroupCost,
  formatMs,
  formatRatio,
  formatTokens,
} from "#modules/llm/workbench/format.ts";
import {
  ProviderDot,
  ShareBar,
  TokenCacheBar,
  LatencyBar,
} from "#modules/llm/workbench/micro-bars.tsx";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import {
  sessionSelection,
  useWorkbench,
} from "#modules/llm/workbench/search.ts";

import { factsFromTurn, promptSplit } from "./request-facts.ts";

/** Whichever of the two is larger: a session is nearly always one of them. */
function sessionCost(row: SessionRow): number {
  return Math.max(row.api_cost_usd, row.subscription_equivalent_usd);
}

function costText(row: SessionRow): string {
  // Without an amount, nothing says which kind of money is missing.
  if (sessionCost(row) === 0) return formatGroupCost(0, row);
  return [
    ...(row.api_cost_usd > 0 || row.subscription_equivalent_usd === 0
      ? [`${formatGroupCost(row.api_cost_usd, row)} API`]
      : []),
    ...(row.subscription_equivalent_usd > 0
      ? [`${formatGroupCost(row.subscription_equivalent_usd, row)} plan`]
      : []),
  ].join(" + ");
}

function TurnRow({
  turn,
  index,
  maxMs,
  onOpen,
}: {
  readonly turn: SessionTurn;
  readonly index: number;
  readonly maxMs: number;
  readonly onOpen: () => void;
}): React.JSX.Element {
  const split = promptSplit(factsFromTurn(turn));
  return (
    <tr>
      <th scope="row">
        <button
          type="button"
          className="llm-row-btn ui-row-link"
          onClick={onOpen}
        >
          {`Turn ${String(index + 1)}`}
        </button>
      </th>
      <td>{age(turn.created_at)}</td>
      <td>{turn.model}</td>
      <td className="ui-num">{formatTokens(turn.output_tokens)}</td>
      <td className="ui-num">{formatRatio(split?.hitRate ?? null)}</td>
      <td className="ui-num">
        {turn.cost_basis === "unknown"
          ? "Unpriced"
          : formatRecordedUsd(turn.cost_usd)}
      </td>
      <td>
        <LatencyBar
          durationMs={turn.duration_ms}
          ttftMs={turn.ttft_ms}
          maxMs={maxMs}
          figure={formatMs(turn.duration_ms)}
          aside={
            turn.ttft_ms === null
              ? undefined
              : `${formatMs(turn.ttft_ms)} first`
          }
        />
      </td>
      <td className="ui-num">{turn.status_code}</td>
    </tr>
  );
}

function ExpandedTurns({
  sessionKey,
  onOpen,
}: {
  readonly sessionKey: string;
  readonly onOpen: (turn: number) => void;
}): React.JSX.Element {
  const turns = useQuery(sessionTurnsQuery(sessionKey));
  return (
    <ReportBlock query={turns} label="Turns">
      {(rows) => (
        <div className="llm-table-scroll">
          <table className="ui-table llm-turns">
            <caption className="ui-sr-only">{`Turns of ${sessionKey}`}</caption>
            <thead>
              <tr>
                <th scope="col">Turn</th>
                <th scope="col">When</th>
                <th scope="col">Model</th>
                <th scope="col" className="ui-num">
                  Out
                </th>
                <th scope="col" className="ui-num">
                  Cached
                </th>
                <th scope="col" className="ui-num">
                  Cost
                </th>
                <th scope="col">Duration, first token</th>
                <th scope="col" className="ui-num">
                  HTTP
                </th>
              </tr>
            </thead>
            <tbody>
              {rows.map((turn, index) => (
                <TurnRow
                  key={turn.id}
                  turn={turn}
                  index={index}
                  maxMs={Math.max(
                    0,
                    ...rows.map((row) => row.duration_ms ?? 0),
                  )}
                  onOpen={() => {
                    onOpen(index + 1);
                  }}
                />
              ))}
            </tbody>
          </table>
        </div>
      )}
    </ReportBlock>
  );
}

function sessionColumns(options: {
  readonly maxCost: number;
  readonly open: (key: string) => void;
}): readonly DataTableColumn<SessionRow>[] {
  return [
    {
      key: "session",
      header: "Session",
      sortValue: (row) => row.last_turn_at,
      exportValue: (row) => row.session_key,
      render: (row) => (
        <span className="llm-entity" data-name="">
          <button
            type="button"
            className="llm-row-btn ui-row-link"
            title={row.session_key}
            onClick={() => {
              options.open(row.session_key);
            }}
          >
            {row.session_key}
          </button>
          <small>
            {`${row.caller ?? "unknown workload"} · ${row.host ?? "unknown host"} · ${age(row.last_turn_at)}`}
          </small>
        </span>
      ),
    },
    {
      key: "turns",
      header: "Turns",
      sortValue: (row) => row.request_count,
      exportValue: (row) => row.request_count,
      render: (row) => (
        <span className="llm-entity">
          <span className="llm-entity-chips">
            <Chip severity="info">
              {`${formatInt(row.request_count)} ${row.request_count === 1 ? "turn" : "turns"}`}
            </Chip>
            {row.error_count === 0 ? null : (
              <Chip severity="error">{`${formatInt(row.error_count)} failed`}</Chip>
            )}
          </span>
          <small title={row.models.join(", ")}>
            {row.providers.map((provider) => (
              <ProviderDot key={provider} provider={provider} />
            ))}
            {row.models.length > 1
              ? `${row.models[0] ?? ""} +${String(row.models.length - 1)}`
              : (row.models[0] ?? "unknown model")}
          </small>
        </span>
      ),
    },
    {
      key: "tokens",
      header: "Tokens",
      sortValue: (row) => row.input_tokens + row.cache_read_tokens,
      exportValue: (row) => row.input_tokens + row.output_tokens,
      render: (row) => (
        <TokenCacheBar
          tokens={row.input_tokens + row.cache_read_tokens + row.output_tokens}
          hitRate={row.cache_hit_rate}
        />
      ),
    },
    {
      key: "cost",
      header: "Cost",
      sortValue: sessionCost,
      exportValue: sessionCost,
      render: (row) => (
        <ShareBar
          value={sessionCost(row)}
          max={options.maxCost}
          figure={costText(row)}
          provider={row.providers[0]}
        />
      ),
    },
  ];
}

export function SessionsTable({
  sessions,
  caption,
  initialCap = 25,
  searchable = true,
}: {
  readonly sessions: readonly SessionRow[];
  readonly caption: string;
  readonly initialCap?: number;
  readonly searchable?: boolean;
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const selected =
    search.selected?.startsWith("session:") === true
      ? search.selected.slice("session:".length)
      : undefined;
  const open = (key: string, turn?: number): void => {
    update({
      selected: sessionSelection(key),
      turn: turn === undefined ? undefined : String(turn),
      traceId: undefined,
    });
  };
  const maxCost = useMemo(
    () => Math.max(0, ...sessions.map((row) => sessionCost(row))),
    [sessions],
  );
  if (sessions.length === 0) {
    return <State kind="empty">No sessions match this slice.</State>;
  }
  return (
    <DataTable
      caption={caption}
      hideCaption
      stack
      rows={sessions}
      rowKey={(row) => row.session_key}
      columns={sessionColumns({ maxCost, open })}
      initialCap={initialCap}
      currentRowKey={selected}
      onCurrentRowChange={open}
      keyboardNavigation
      renderExpanded={(row) => (
        <ExpandedTurns
          sessionKey={row.session_key}
          onOpen={(turn) => {
            open(row.session_key, turn);
          }}
        />
      )}
      {...(searchable
        ? {
            searchText: (row: SessionRow) =>
              [row.session_key, row.caller, row.host, ...row.models].join(" "),
            searchPlaceholder: "Search loaded sessions",
          }
        : {})}
    />
  );
}
