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
 * archived object is its own, so match on what both records state. Several
 * matches prove nothing about which one is right.
 */
export function archiveRowsForTurn(
  rows: readonly TraceArchiveRow[],
  turn: SessionTurn,
): readonly TraceArchiveRow[] {
  return rows.filter(
    (row) =>
      row.trace_id === turn.trace_id &&
      row.input_tokens === turn.input_tokens &&
      row.output_tokens === turn.output_tokens &&
      row.status_code === turn.status_code,
  );
}

/** Only for turns that name no archived object, which older ones do not. */
function MatchNotice({
  count,
}: {
  readonly count: number;
}): React.JSX.Element | null {
  if (count === 0) return null;
  return count === 1 ? (
    <Banner severity="info">
      Match not certain. These messages come from the archived request with the
      same trace, tokens and status. The gateway did not yet record the exact
      one when this turn ran.
    </Banner>
  ) : (
    <Banner severity="warning">
      {`${formatInt(count)} archived requests fit this turn, so the match is not certain and no messages are shown.`}
    </Banner>
  );
}

type TurnDetailProps = {
  readonly turn: SessionTurn;
  readonly sessionStart: string;
};

/** A turn with a span names its archived object, if the archive index has one. */
function LinkedTurn({
  turn,
}: Pick<TurnDetailProps, "turn">): React.JSX.Element {
  const key = turn.trace_id === null ? null : turn.archive_key;
  const payload = useQuery({
    ...llmTracePayloadQuery(turn.trace_id ?? "", key ?? undefined),
    enabled: key !== null,
  });
  return (
    <RequestDetail
      facts={factsFromTurn(turn)}
      payload={key === null ? null : payload}
      missing="No archive found for this turn. The gateway archives a request shortly after it ends, so a new one may still appear."
    />
  );
}

/** A turn from before the gateway kept spans: look for what fits it. */
function UnlinkedTurn({
  turn,
  sessionStart,
}: TurnDetailProps): React.JSX.Element {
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
  const matches = archiveRowsForTurn(archive.data ?? [], turn);
  // A session known only by its trace has one request, so the id is enough.
  const alone = turn.session_id === null && turn.launch_id === null;
  const located =
    turn.trace_id !== null &&
    (alone || archive.isPending || matches.length === 1);
  const payload = useQuery({
    ...llmTracePayloadQuery(turn.trace_id ?? "", matches[0]?.archive_key),
    enabled: turn.trace_id !== null && (alone || matches.length === 1),
  });
  return (
    <>
      {!alone && archive.isError ? (
        <Banner severity="warning">
          The archive index could not be read, so the messages of this turn are
          not shown.
        </Banner>
      ) : null}
      <MatchNotice count={alone ? 0 : matches.length} />
      <RequestDetail
        facts={factsFromTurn(turn)}
        payload={located ? payload : null}
      />
    </>
  );
}

function TurnDetail({
  turn,
  sessionStart,
}: TurnDetailProps): React.JSX.Element {
  return (
    <>
      <RequestFactsRow facts={factsFromTurn(turn)} />
      {turn.span_id === null ? (
        <UnlinkedTurn turn={turn} sessionStart={sessionStart} />
      ) : (
        <LinkedTurn turn={turn} />
      )}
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
