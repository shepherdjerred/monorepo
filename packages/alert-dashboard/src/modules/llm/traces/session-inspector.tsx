import { Banner, State } from "@shepherdjerred/console-ui";
import { Temporal } from "@js-temporal/polyfill";
import { useQuery } from "@tanstack/react-query";

import { llmTracePayloadQuery } from "#modules/llm/api.ts";
import { LlmApiError } from "#modules/llm/reports/api-error.ts";
import {
  sessionTurnsQuery,
  turnArchiveQuery,
  TURNS_LIMIT,
} from "#modules/llm/reports/api.ts";
import type { SessionTurn } from "#modules/llm/reports/schema.ts";
import type { TraceArchiveRow } from "#modules/llm/schema.ts";
import { formatInt } from "#modules/llm/presentation.ts";
import { ContextInspector } from "#modules/llm/workbench/context-inspector.tsx";
import {
  formatGroupCost,
  formatMs,
  formatTokens,
} from "#modules/llm/workbench/format.ts";
import { ReportBlock } from "#modules/llm/workbench/report-block.tsx";
import { useWorkbench } from "#modules/llm/workbench/search.ts";

import { RequestDetail, RequestFactsRow } from "./request-detail.tsx";
import { factsFromTurn, promptSplit } from "./request-facts.ts";
import { SessionStepper } from "./session-stepper.tsx";

function epoch(iso: string): number {
  return Temporal.Instant.from(iso).epochMilliseconds;
}

/**
 * A harness can put many requests in one trace, and a turn does not say which
 * archived object is its own, so match on what both records state.
 */
export function archiveRowForTurn(
  rows: readonly TraceArchiveRow[],
  turn: SessionTurn,
): TraceArchiveRow | undefined {
  return rows
    .filter(
      (row) =>
        row.trace_id === turn.trace_id &&
        row.input_tokens === turn.input_tokens &&
        row.output_tokens === turn.output_tokens &&
        row.status_code === turn.status_code,
    )
    .toSorted(
      (left, right) =>
        Math.abs(epoch(left.started_at) - epoch(turn.created_at)) -
        Math.abs(epoch(right.started_at) - epoch(turn.created_at)),
    )[0];
}

function TurnDetail({
  turn,
  sessionStart,
}: {
  readonly turn: SessionTurn;
  readonly sessionStart: string;
}): React.JSX.Element {
  const since = Temporal.Instant.from(sessionStart)
    .subtract({ hours: 1 })
    .toString();
  const archive = useQuery(
    turnArchiveQuery({
      trace_id: turn.trace_id,
      session_id: turn.session_id,
      launch_id: turn.launch_id,
      since,
    }),
  );
  const row = archiveRowForTurn(archive.data ?? [], turn);
  // A session known only by its trace has one request, so the id is enough.
  const alone = turn.session_id === null && turn.launch_id === null;
  const located =
    turn.trace_id !== null &&
    (alone || row !== undefined || !archive.isSuccess);
  const payload = useQuery({
    ...llmTracePayloadQuery(turn.trace_id ?? "", row?.archive_key),
    enabled: located && !(row === undefined && !alone && archive.isPending),
  });
  const facts = factsFromTurn(turn);
  return (
    <>
      <RequestFactsRow facts={facts} />
      {!alone && archive.isError ? (
        <Banner severity="warning">
          The archive index could not be read. The messages below may belong to
          another request of the same trace.
        </Banner>
      ) : null}
      <RequestDetail facts={facts} payload={located ? payload : null} />
    </>
  );
}

function SessionTotals({
  turns,
}: {
  readonly turns: readonly SessionTurn[];
}): React.JSX.Element | null {
  const first = turns[0];
  const last = turns.at(-1);
  if (first === undefined || last === undefined) return null;
  const add = (read: (turn: SessionTurn) => number) =>
    turns.reduce((sum, turn) => sum + read(turn), 0);
  const cost = (mode: "api" | "subscription") => {
    const own = turns.filter((turn) => turn.billing_mode === mode);
    return own.length === 0
      ? null
      : formatGroupCost(
          own.reduce((sum, turn) => sum + turn.cost_usd, 0),
          {
            request_count: own.length,
            unpriced_request_count: own.filter(
              (turn) => turn.cost_basis === "unknown",
            ).length,
          },
        );
  };
  const api = cost("api");
  const plan = cost("subscription");
  const tokens = add((turn) => {
    const split = promptSplit(factsFromTurn(turn));
    return (
      turn.output_tokens +
      (split === null ? 0 : split.uncached + split.cached + split.written)
    );
  });
  return (
    <dl className="llm-session-totals">
      <div>
        <dt>Tokens</dt>
        <dd>{formatTokens(tokens)}</dd>
      </div>
      <div>
        <dt>{plan === null ? "API cost" : "Plan equivalent"}</dt>
        <dd>{plan ?? api}</dd>
      </div>
      {plan !== null && api !== null ? (
        <div>
          <dt>API cost</dt>
          <dd>{api}</dd>
        </div>
      ) : null}
      <div>
        <dt>First to last turn</dt>
        <dd>
          {last.id === first.id
            ? "One turn"
            : formatMs(epoch(last.created_at) - epoch(first.created_at))}
        </dd>
      </div>
      <div>
        <dt>Workload, host</dt>
        <dd>{`${last.caller}, ${last.host ?? "unknown host"}`}</dd>
      </div>
    </dl>
  );
}

function SessionTurns({
  turns,
}: {
  readonly turns: readonly SessionTurn[];
}): React.JSX.Element {
  const { search, update } = useWorkbench();
  const current = Math.min(search.turn ?? turns.length, turns.length);
  const turn = turns[current - 1];
  const first = turns[0];
  if (turn === undefined || first === undefined) {
    return <State kind="empty">This session has no recorded turns.</State>;
  }
  return (
    <>
      <SessionTotals turns={turns} />
      {turns.length === TURNS_LIMIT ? (
        <p className="llm-muted">
          {`Only the first ${formatInt(TURNS_LIMIT)} turns are listed.`}
        </p>
      ) : null}
      <SessionStepper
        turns={turns}
        current={current}
        onSelect={(next) => {
          update({ turn: String(next) }, { replace: true });
        }}
      />
      <TurnDetail turn={turn} sessionStart={first.created_at} />
    </>
  );
}

export function SessionInspector({
  sessionKey,
  onClose,
}: {
  readonly sessionKey: string;
  readonly onClose: () => void;
}): React.JSX.Element {
  const turns = useQuery(sessionTurnsQuery(sessionKey));
  const missing =
    turns.error instanceof LlmApiError && turns.error.status === 404;
  return (
    <ContextInspector kind="Session" title={sessionKey} onClose={onClose}>
      {missing ? (
        <State kind="empty">The ledger has no session with this key.</State>
      ) : (
        <ReportBlock query={turns} label="Session turns">
          {(rows) => <SessionTurns turns={rows} />}
        </ReportBlock>
      )}
    </ContextInspector>
  );
}
