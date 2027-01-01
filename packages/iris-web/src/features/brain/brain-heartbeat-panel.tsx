import { Loaded } from "@shepherdjerred/loaded";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Activity, MessageSquare } from "lucide-react";
import * as BrainDoc from "#src/features/brain/brain-doc-editor.tsx";
import { announceStatus } from "#src/sync/announcer.ts";
import { useTRPC, useTRPCClient } from "#src/sync/trpc.ts";

const OUTCOMES = {
  never: "Not run",
  quiet_hours: "Quiet hours",
  unchanged: "Unchanged ($0.00)",
  silent: "All clear",
  notified: "Notified",
  error: "Error",
} as const;
type HeartbeatOutcome = keyof typeof OUTCOMES;

const hbBadge = (o: HeartbeatOutcome) => (
  <span
    className={`iris-pill iris-hb-outcome${o === "silent" ? " iris-hb-badge-clear" : ""}`}
    data-outcome={o}
  >
    {OUTCOMES[o]}
  </span>
);

export function BrainHeartbeatPanel(p: {
  readonly onNavigateSession: (sessionId: string, messageId?: string) => void;
}) {
  const trpc = useTRPC();
  const client = useTRPCClient();
  const qc = useQueryClient();
  const statusQ = useQuery({
    ...trpc.heartbeat.status.queryOptions(),
    refetchInterval: (query) =>
      query.state.data?.running === true ? 2500 : 15_000,
    refetchIntervalInBackground: false,
  });
  const historyQ = useQuery(trpc.heartbeat.history.queryOptions({ limit: 50 }));
  const runNow = useMutation({
    mutationFn: () => client.heartbeat.runNow.mutate(),
    onSuccess: (res) => {
      const keys = [
        trpc.heartbeat.status.queryKey(),
        trpc.heartbeat.history.queryKey(),
        trpc.sessions.list.queryKey(),
        trpc.sessions.get.queryKey({ sessionId: "home" }),
      ];
      for (const queryKey of keys) void qc.invalidateQueries({ queryKey });
      announceStatus(`Heartbeat finished: ${res.summary}`);
    },
  });
  return (
    <>
      <BrainDoc.BrainQuery query={statusQ} staleLabel="heartbeat status">
        {(s) => (
          <section className="iris-hb-summary">
            <div className="iris-surface-bar">
              <div>
                <h2 className="iris-lib-title">Proactive Heartbeat</h2>
                <span className="iris-message-meta">
                  {s.lastSummary ??
                    "Zero-token snapshot diff before waking Iris."}
                </span>
              </div>
              <button
                type="button"
                className="iris-btn iris-btn-primary iris-btn-sm"
                disabled={runNow.isPending || s.running}
                onClick={() => {
                  runNow.mutate();
                }}
              >
                <Activity
                  size={14}
                  className={s.running ? "iris-hb-pulse" : undefined}
                  aria-hidden="true"
                />{" "}
                {runNow.isPending || s.running
                  ? "Running…"
                  : "Run heartbeat now"}
              </button>
            </div>
            {runNow.error !== null && (
              <div className="iris-error-banner" role="alert">
                {Loaded.messageOf(runNow.error)}
              </div>
            )}
            <dl className="iris-hb-stats iris-hb-grid">
              {(
                [
                  ["Schedule", s.schedule],
                  ["Quiet hours", s.quietHours],
                  ["Last outcome", hbBadge(s.lastOutcome)],
                  ["Last run", BrainDoc.formatBrainTimestamp(s.lastRunAt)],
                ] as const
              ).map(([label, val]) => (
                <div key={label}>
                  <dt>{label}</dt>
                  <dd>{val}</dd>
                </div>
              ))}
            </dl>
          </section>
        )}
      </BrainDoc.BrainQuery>
      <h2 className="iris-surface-kicker">Recent Ticks</h2>
      <BrainDoc.BrainQuery query={historyQ} staleLabel="heartbeat log">
        {(history) =>
          history.entries.length === 0 ? (
            <BrainDoc.BrainEmpty
              icon={<Activity size={24} aria-hidden="true" />}
              title="No heartbeat ticks yet"
              body="Scheduled checks and manual runs appear here with outcomes and Home links."
            />
          ) : (
            <ol className="iris-brain-list" role="list">
              {history.entries.map((e, i) => (
                <li key={`${e.timestamp}-${String(i)}`} className="iris-hb-row">
                  <div className="iris-surface-bar">
                    <div className="iris-surface-chips">
                      {hbBadge(e.outcome)}
                      <span className="iris-pill">
                        {e.trigger === "manual" ? "Manual" : "Scheduled"}
                      </span>
                      <time className="iris-lib-meta" dateTime={e.timestamp}>
                        {BrainDoc.formatBrainTimestamp(e.timestamp)}
                      </time>
                    </div>
                    {(e.messageId ?? "") !== "" && (
                      <button
                        type="button"
                        className="iris-btn iris-btn-sm"
                        onClick={() => {
                          p.onNavigateSession("home", e.messageId);
                        }}
                      >
                        <MessageSquare size={13} aria-hidden="true" /> View in
                        Home
                      </button>
                    )}
                  </div>
                  <p>{e.summary}</p>
                </li>
              ))}
            </ol>
          )
        }
      </BrainDoc.BrainQuery>
    </>
  );
}
