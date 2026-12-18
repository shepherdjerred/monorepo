import { setPlaybackStates } from "@shepherdjerred/streambot/observability/metrics.ts";
import { describeSnapshot } from "@shepherdjerred/streambot/session/status-snapshot.ts";
import type { Session } from "@shepherdjerred/streambot/session/session-types.ts";

/** Items queued across every session. */
export function totalQueueLength(
  sessions: ReadonlyMap<string, Session>,
): number {
  let total = 0;
  for (const session of sessions.values())
    total += session.actor.getSnapshot().context.queue.length;
  return total;
}

/** Publishes each session's machine state to the `streambot_playback_state` gauge. */
export function updatePlaybackStates(
  sessions: ReadonlyMap<string, Session>,
): void {
  setPlaybackStates(
    [...sessions.values()].map(
      (s) => describeSnapshot(s.actor.getSnapshot()).stateName,
    ),
  );
}
