import { useCallback, useEffect, useReducer, useState } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import {
  RoomSchema,
  RoomStreamErrorSchema,
  type WebRoom,
} from "@shepherdjerred/streambot/web/shared/contracts.ts";
import {
  apiRequest,
  apiUrl,
} from "@shepherdjerred/streambot/web/client/api.ts";
import type { RoomClock } from "./position.ts";
import {
  INITIAL_CONNECTION,
  nextConnection,
  refusalFor,
} from "./room-connection.ts";

export type RoomView = {
  readonly room: WebRoom;
  readonly clock: RoomClock;
};

function parseJson(data: string): unknown {
  try {
    return JSON.parse(data);
  } catch {
    return undefined;
  }
}

function parseRoom(data: string): WebRoom | null {
  const parsed = RoomSchema.safeParse(parseJson(data));
  if (parsed.success) return parsed.data;
  console.error("Streambot room event did not match its contract");
  return null;
}

/**
 * Shows `room` unless the page already shows a newer snapshot. A refetch can answer after a
 * stream event that was built later, and must not put the older room back on screen.
 */
function showNewer(room: WebRoom) {
  return (current: RoomView | null): RoomView =>
    current !== null && current.room.serverTime > room.serverTime
      ? current
      : {
          room,
          clock: { serverTime: room.serverTime, receivedAt: Date.now() },
        };
}

async function refetchRoom(
  params: Readonly<Record<string, string>>,
  signal: AbortSignal,
  accept: (room: WebRoom) => void,
): Promise<void> {
  const result = await apiRequest(apiUrl("/api/room", params), RoomSchema, {
    signal,
  });
  // A response for a stream this effect already closed (another server, a restored page) is
  // dropped even when it finished before the abort.
  if (result.ok && !signal.aborted) accept(result.data);
}

/**
 * The viewer's room, pushed over `/api/room/events`. The server sends a full snapshot on every
 * (re)connect, so no event is ever merged into older state. When the browser gives up on the
 * stream (a non-200 answer, or the terminal `unavailable` event) the page waits with backoff,
 * refetches `/api/room` (which also reveals an expired sign-in) and opens a new stream.
 */
export function useRoom(guildHint: string | null, enabled: boolean) {
  const [snapshot, setSnapshot] = useState<{
    guildHint: string | null;
    view: RoomView;
  } | null>(null);
  const [connection, dispatch] = useReducer(nextConnection, INITIAL_CONNECTION);
  const [generation, setGeneration] = useState(0);
  const accept = useCallback(
    (room: WebRoom) => {
      setSnapshot((current) => ({
        guildHint,
        view: showNewer(room)(
          current?.guildHint === guildHint ? current.view : null,
        ),
      }));
    },
    [guildHint],
  );

  useEffect(() => {
    if (!enabled) return;
    const params = { guildId: guildHint ?? "" };
    const source = new EventSource(apiUrl("/api/room/events", params));
    const refetch = new AbortController();
    // Every new stream starts connecting, including after a refusal: a new server or a restored
    // page may be allowed where the last one was not.
    dispatch({ type: "reopen" });
    let reconnecting = false;
    source.addEventListener("open", () => {
      // An automatic reconnect: the new stream's first event is a full snapshot, and the
      // refetch covers anything the page missed while the connection was down.
      if (!reconnecting) return;
      reconnecting = false;
      void refetchRoom(params, refetch.signal, accept);
    });
    source.addEventListener("room", (event) => {
      if (source.readyState === EventSource.CLOSED) return;
      const data: unknown = event.data;
      const room = typeof data === "string" ? parseRoom(data) : null;
      if (room === null) return;
      accept(room);
      dispatch({ type: "room" });
    });
    source.addEventListener("error", (event) => {
      if (event instanceof MessageEvent && typeof event.data === "string") {
        // The server's terminal `error` event: the stream ends after it.
        const parsed = RoomStreamErrorSchema.safeParse(parseJson(event.data));
        source.close();
        refetch.abort();
        const code = parsed.success ? parsed.data.code : "unavailable";
        if (code !== "unavailable") setSnapshot(null);
        dispatch({ type: "terminal", code });
        return;
      }
      const closed = source.readyState === EventSource.CLOSED;
      reconnecting = !closed;
      dispatch({ type: "dropped", closed });
    });
    // Leaving the page (including into the back/forward cache) releases the stream at once rather
    // than when the server next writes to it; a restored page opens a fresh one.
    const hide = () => {
      source.close();
    };
    const show = (event: PageTransitionEvent) => {
      if (event.persisted) setGeneration((value) => value + 1);
    };
    globalThis.addEventListener("pagehide", hide);
    globalThis.addEventListener("pageshow", show);
    return () => {
      globalThis.removeEventListener("pagehide", hide);
      globalThis.removeEventListener("pageshow", show);
      refetch.abort();
      source.close();
    };
  }, [accept, enabled, guildHint, generation]);

  useEffect(() => {
    if (connection.status !== "waiting") return;
    const controller = new AbortController();
    const retry = async () => {
      const result = await apiRequest(
        apiUrl("/api/room", { guildId: guildHint ?? "" }),
        RoomSchema,
        { signal: controller.signal },
      );
      if (controller.signal.aborted) return;
      const reason = result.ok
        ? null
        : refusalFor(result.failure.status, result.failure.code);
      if (reason !== null) {
        setSnapshot(null);
        dispatch({ type: "refused", reason });
        return;
      }
      if (result.ok) accept(result.data);
      setGeneration((value) => value + 1);
    };
    const timer = setTimeout(() => {
      void retry();
    }, connection.delayMs);
    return () => {
      clearTimeout(timer);
      controller.abort();
    };
  }, [accept, connection, guildHint]);

  const view =
    enabled && snapshot?.guildHint === guildHint ? snapshot.view : null;
  const state =
    connection.status === "stopped"
      ? Loaded.failed(connection.reason)
      : view === null
        ? Loaded.loading()
        : connection.status === "live"
          ? Loaded.done(view)
          : Loaded.degraded(view, [
              { path: [], error: "Room connection interrupted" },
            ]);

  return {
    state,
    connection,
    /** Try again after a refusal, for example once the viewer was given access. */
    reconnect: () => {
      setGeneration((value) => value + 1);
    },
  };
}
