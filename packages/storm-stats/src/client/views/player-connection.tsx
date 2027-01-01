import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatDurationMs,
  formatPing,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { HEALTH_IMPACT_MINUTES } from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import {
  MIN_COMPARISON_PLAYERS,
  type ConnectionVisit,
  type OwnerConnectionResponse,
} from "@shepherdjerred/storm-stats/shared/owner-connection.ts";
import "./player-connection.css";

const outcomeLabels = {
  timeout: "Timed out",
  disconnect: "Disconnected",
  shutdown: "Server interruption",
  ongoing: "In progress",
  other: "Other ending",
  unknown: "Ending unknown",
} as const;

const visitTime = new Intl.DateTimeFormat("en-US", {
  timeZone: "America/Los_Angeles",
  month: "short",
  day: "numeric",
  year: "numeric",
  hour: "numeric",
  minute: "2-digit",
  second: "2-digit",
});

function duration(ms: number) {
  return ms === 0 ? "0s" : ms < 1000 ? "<1s" : formatDurationMs(ms);
}

function ReadingSummary({ visit }: { readonly visit: ConnectionVisit }) {
  const { lastReading, comparedAt, peerComparison, tickSample } = visit;
  const old =
    lastReading !== null &&
    comparedAt !== null &&
    Date.parse(comparedAt) - Date.parse(lastReading.recordedAt) >=
      HEALTH_IMPACT_MINUTES * 60_000;
  return (
    <dl className="connection-readings">
      <div>
        <dt>Last recorded ping</dt>
        <dd>
          {lastReading === null
            ? "Unavailable"
            : formatPing(lastReading.pingMs)}
        </dd>
        <dd>
          {lastReading === null
            ? "No saved ping"
            : old
              ? "Outside the comparison window"
              : "Reply age unknown"}
        </dd>
      </div>
      <div>
        <dt>Other players</dt>
        <dd>
          {peerComparison === null
            ? "Unavailable"
            : formatPing(peerComparison.medianPingMs)}
        </dd>
        <dd>
          {peerComparison === null
            ? "No qualifying group"
            : `Median of ${formatCount(peerComparison.players, "player")}`}
        </dd>
      </div>
      <div>
        <dt>Server tick rate</dt>
        <dd>
          {tickSample === null
            ? "Unavailable"
            : `${formatDecimal(tickSample.tps1m, 2)} TPS`}
        </dd>
        <dd>
          {tickSample === null
            ? "No nearby sample"
            : formatDateTime(tickSample.capturedAt)}
        </dd>
      </div>
    </dl>
  );
}

function VisitTimeline({ visit }: { readonly visit: ConnectionVisit }) {
  const { startedAt, endedAt, firstReading, lastReading, recordedCount } =
    visit;
  const elapsed = (at: string) =>
    "+" + duration(Date.parse(at) - Date.parse(startedAt));
  return (
    <>
      <h3>What happened during your visit</h3>
      <ol className="connection-events">
        <li>
          <span>+0s</span> You joined on {formatPlatform(visit.platform)}.
        </li>
        {firstReading !== null && recordedCount > 1 ? (
          <li>
            <span>{elapsed(firstReading.recordedAt)}</span> First recorded ping
            of {formatPing(firstReading.pingMs)}.
          </li>
        ) : null}
        {lastReading === null ? null : (
          <li>
            <span>{elapsed(lastReading.recordedAt)}</span>{" "}
            {recordedCount === 1 ? "Only" : "Last"} recorded ping of{" "}
            {formatPing(lastReading.pingMs)}.
          </li>
        )}
        {endedAt === null ? null : (
          <li>
            <span>{elapsed(endedAt)}</span> {outcomeLabels[visit.outcome]}.
          </li>
        )}
      </ol>
    </>
  );
}

function VisitComparison({ visit }: { readonly visit: ConnectionVisit }) {
  const { comparedAt, medianPingMs, peerComparison } = visit;
  if (comparedAt === null) return <p>No comparison time was recorded.</p>;
  return (
    <details>
      <summary>Compare with the server</summary>
      <p>
        This compares the {HEALTH_IMPACT_MINUTES} minutes ending{" "}
        {visitTime.format(Date.parse(comparedAt))} PT. Each other{" "}
        {formatPlatform(visit.platform)} player counts once, using their median
        recorded ping. We exclude your other visits, empty intervals and missing
        or zero pings.
      </p>
      <p>
        <strong>Your visit</strong>{" "}
        {medianPingMs === null
          ? "had no usable readings."
          : `had a median recorded ping of ${formatPing(medianPingMs)}.`}
      </p>
      {peerComparison === null ? (
        <p>
          We hide comparisons with fewer than {MIN_COMPARISON_PLAYERS} other
          measured players.
        </p>
      ) : (
        <p>
          <strong>{formatCount(peerComparison.players, "other player")}</strong>{" "}
          had a median of {formatPing(peerComparison.medianPingMs)}.{" "}
          {peerComparison.timeoutObserved
            ? "At least one had a recorded timeout."
            : "None had a recorded timeout."}
        </p>
      )}
    </details>
  );
}

function VisitDetails({
  visit,
  next,
}: {
  readonly visit: ConnectionVisit;
  readonly next: ConnectionVisit | undefined;
}) {
  const { endedAt, reportCode, outcome } = visit;
  const gap =
    next === undefined || endedAt === null
      ? null
      : Date.parse(next.startedAt) - Date.parse(endedAt);
  return (
    <article className="panel">
      <div className="panel-header">
        <h2>
          {outcomeLabels[outcome]} · {duration(visit.connectedMs)}
        </h2>
        <span className="panel-subtitle">
          Joined {visitTime.format(Date.parse(visit.startedAt))} PT
        </span>
      </div>
      <div role="status">
        <h3>
          {outcome === "timeout"
            ? "The server recorded a timeout"
            : formatCount(visit.recordedCount, "saved ping reading")}
        </h3>
        <p>
          {outcome === "timeout"
            ? "This category groups missed keep-alive checks and network timeouts. It cannot identify where the connection failed. "
            : null}
          {visit.recordedCount === 0
            ? "No ping was recorded during this visit."
            : "Periodic readings can repeat an earlier ping. They do not show when your client last replied."}
        </p>
      </div>
      <ReadingSummary visit={visit} />
      <VisitTimeline visit={visit} />
      {next !== undefined && gap !== null && gap >= 0 ? (
        <p className="connection-note">
          Your next recorded visit began <strong>{duration(gap)} later</strong>.{" "}
          {next.endedAt === null
            ? "Its end time is unknown."
            : `It lasted ${duration(next.connectedMs)}.`}
        </p>
      ) : null}
      {reportCode === null ? null : (
        <p className="connection-note">
          Give staff report code <code>{reportCode}</code> if you need help.
          Reports are available for seven days.
        </p>
      )}
      <VisitComparison visit={visit} />
    </article>
  );
}

export function ConnectionHistory({
  data,
  selected,
  onSelect,
}: {
  readonly data: OwnerConnectionResponse;
  readonly selected: string | null;
  readonly onSelect: (id: string) => void;
}) {
  const { visits } = data;
  const index = Math.max(
    0,
    visits.findIndex((v) => v.sessionId === selected),
  );
  const visit = visits[index];
  if (visit === undefined) return <p>You have no recorded visits yet.</p>;
  return (
    <div className="connection-history">
      <section className="panel">
        <div className="panel-header">
          <h2>Recent visits</h2>
        </div>
        <p>Private to your linked account. Times are Pacific.</p>
        <div
          role="group"
          aria-label="Select your visit"
          className="connection-picker"
        >
          {visits.map((item) => (
            <button
              type="button"
              key={item.sessionId}
              aria-pressed={item.sessionId === visit.sessionId}
              onClick={() => {
                onSelect(item.sessionId);
              }}
            >
              <time dateTime={item.startedAt}>
                {visitTime.format(Date.parse(item.startedAt))}
              </time>
              <span>
                {formatPlatform(item.platform)} · {duration(item.connectedMs)}
              </span>
              <strong
                className={
                  item.outcome === "timeout" ? "connection-timeout" : undefined
                }
              >
                {outcomeLabels[item.outcome]}
              </strong>
            </button>
          ))}
        </div>
        <p className="panel-subtitle">
          While playing, use <code>/ping</code> to check your connection. A
          stalled connection can delay the reply.
        </p>
      </section>
      <VisitDetails visit={visit} next={visits[index - 1]} />
    </div>
  );
}
