/** Your recent visits and what the server saw of your connection. */
import type { ReactNode } from "react";
import { HEALTH_IMPACT_MINUTES } from "@shepherdjerred/storm-stats/shared/health-sample.ts";
import {
  MIN_COMPARISON_PLAYERS,
  type ConnectionVisit,
} from "@shepherdjerred/storm-stats/shared/owner-connection.ts";
import {
  formatCount,
  formatDateTime,
  formatDecimal,
  formatDurationMs,
  formatPing,
  formatPlatform,
} from "@shepherdjerred/storm-stats/shared/format/format.ts";
import { Facts, type Fact } from "./parts.tsx";

const ENDINGS: Readonly<Record<ConnectionVisit["outcome"], string>> = {
  timeout: "Timed out",
  disconnect: "Disconnected",
  shutdown: "Server interruption",
  ongoing: "In progress",
  other: "Other ending",
  unknown: "Ending unknown",
};

function duration(ms: number): string {
  if (ms === 0) return "0s";
  return ms < 1000 ? "<1s" : formatDurationMs(ms);
}

function readingFacts(visit: ConnectionVisit): Fact[] {
  const { lastReading, comparedAt, peerComparison, tickSample } = visit;
  const stale =
    lastReading !== null &&
    comparedAt !== null &&
    Date.parse(comparedAt) - Date.parse(lastReading.recordedAt) >=
      HEALTH_IMPACT_MINUTES * 60_000;
  const reading =
    lastReading === null
      ? "No saved ping"
      : `${formatPing(lastReading.pingMs)}, ${stale ? "too old to compare" : "reply age unknown"}`;
  return [
    ["Last recorded ping", reading],
    [
      "Other players",
      peerComparison === null
        ? `Hidden with fewer than ${String(MIN_COMPARISON_PLAYERS)} others`
        : `${formatPing(peerComparison.medianPingMs)}, median of ${formatCount(peerComparison.players, "player")}${peerComparison.timeoutObserved ? "; at least one timed out" : ""}`,
    ],
    [
      "Your median ping",
      visit.medianPingMs === null
        ? "No usable readings"
        : formatPing(visit.medianPingMs),
    ],
    [
      "Server tick rate",
      tickSample === null
        ? "No nearby sample"
        : `${formatDecimal(tickSample.tps1m, 2)} TPS`,
    ],
  ];
}

function timeline(visit: ConnectionVisit): Fact[] {
  const { startedAt, endedAt, firstReading, lastReading } = visit;
  const at = (time: string) =>
    `+${duration(Date.parse(time) - Date.parse(startedAt))}`;
  return [
    ["+0s", `You joined on ${formatPlatform(visit.platform)}`],
    ...(firstReading === null || visit.recordedCount < 2
      ? []
      : [
          [
            at(firstReading.recordedAt),
            `First recorded ping of ${formatPing(firstReading.pingMs)}`,
          ] as const,
        ]),
    ...(lastReading === null
      ? []
      : [
          [
            at(lastReading.recordedAt),
            `Last recorded ping of ${formatPing(lastReading.pingMs)}`,
          ] as const,
        ]),
    ...(endedAt === null
      ? []
      : [[at(endedAt), ENDINGS[visit.outcome]] as const]),
  ];
}

function Visit({
  visit,
  next,
}: {
  readonly visit: ConnectionVisit;
  /** The visit after this one. */
  readonly next: ConnectionVisit | undefined;
}) {
  const gap =
    next === undefined || visit.endedAt === null
      ? null
      : Date.parse(next.startedAt) - Date.parse(visit.endedAt);
  return (
    <>
      <h3>
        {ENDINGS[visit.outcome]} · {duration(visit.connectedMs)}
      </h3>
      <p>
        {visit.outcome === "timeout"
          ? "A timeout covers missed keep-alive checks and network timeouts, so it can’t say where the connection failed. "
          : ""}
        {visit.recordedCount === 0
          ? "No ping was recorded during this visit."
          : "Periodic readings can repeat an earlier ping. They don’t show when your client last replied."}
      </p>
      <Facts items={readingFacts(visit)} />
      <h3>What happened</h3>
      <Facts items={timeline(visit)} />
      {gap !== null && gap >= 0 ? (
        <p>You came back {duration(gap)} later.</p>
      ) : null}
      {visit.reportCode === null ? null : (
        <p>
          Give staff report code <code>{visit.reportCode}</code> if you need
          help. Reports last seven days.
        </p>
      )}
      <p className="stormMuted">
        The comparison covers {HEALTH_IMPACT_MINUTES} minutes. Each other player
        on your platform counts once; missing and zero pings are left out.
      </p>
    </>
  );
}

export function ConnectionHistory({
  visits,
  selected,
  onSelect,
}: {
  readonly visits: readonly ConnectionVisit[];
  readonly selected: string | null;
  readonly onSelect: (id: string) => void;
}): ReactNode {
  const index = Math.max(
    0,
    visits.findIndex((visit) => visit.sessionId === selected),
  );
  const visit = visits[index];
  if (visit === undefined) return <p>You have no recorded visits yet.</p>;
  return (
    <>
      <p>Private to your linked account. Times are Pacific.</p>
      <div
        role="group"
        aria-label="Select your visit"
        className="profileVisits"
      >
        {visits.map((item) => (
          <button
            type="button"
            className="statsButton"
            key={item.sessionId}
            aria-pressed={item.sessionId === visit.sessionId}
            onClick={() => {
              onSelect(item.sessionId);
            }}
          >
            {formatDateTime(item.startedAt)} · {ENDINGS[item.outcome]}
          </button>
        ))}
      </div>
      <Visit visit={visit} next={visits[index - 1]} />
      <p className="stormMuted">
        While playing, use <code>/ping</code> to check your connection.
      </p>
    </>
  );
}
