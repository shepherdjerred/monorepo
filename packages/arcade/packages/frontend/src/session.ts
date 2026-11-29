import { useEffect, useMemo, useState } from "react";
import { Loaded } from "@shepherdjerred/loaded";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { io, type Socket } from "socket.io-client";
import {
  AccessSchema,
  RoomSnapshotSchema,
  type Access,
  type RoomRequest,
  type RoomSnapshot,
} from "@arcade/common/protocol.ts";
import { StatsSchema } from "@arcade/common/stats.ts";
import { SessionViewSchema, type GameId } from "@arcade/common/catalog.ts";
import { z } from "zod";

export type RoomConnection = {
  snapshot: Loaded<RoomSnapshot>;
  connected: boolean;
  error: string | null;
  access: Access | null;
  socket: Socket;
  send: (request: RoomRequest) => void;
  reconnect: () => void;
};

function afterConnectionFailure(
  previous: Loaded<RoomSnapshot>,
  message: string,
): Loaded<RoomSnapshot> {
  const room = Loaded.getOrElse(previous, null);
  return room === null
    ? Loaded.failed(message)
    : Loaded.degraded(room, [{ path: [], error: message }]);
}

export function useRoom(guildId: string, gameId: GameId): RoomConnection {
  const client = useQueryClient();
  const socket: Socket = useMemo(
    () => io({ transports: ["websocket"], autoConnect: false }),
    [],
  );
  const [snapshot, setSnapshot] = useState<Loaded<RoomSnapshot>>(
    Loaded.loading,
  );
  const [error, setError] = useState<string | null>(null);
  const [access, setAccess] = useState<Access | null>(null);
  useEffect(() => {
    let roomReady = false;
    const subscribe = () => {
      roomReady = false;
      setAccess(null);
      setSnapshot((previous) =>
        previous.status === "degraded"
          ? { ...previous, fetching: true }
          : Loaded.loading(),
      );
      socket.emit("request", { kind: "subscribe", guildId, gameId });
    };
    const receive = (message: unknown) => {
      const result = RoomSnapshotSchema.safeParse(message);
      if (!result.success) {
        roomReady = false;
        setAccess(null);
        setSnapshot(
          Loaded.failed(
            "Arcade received invalid game data. Reload the panel to reconnect.",
          ),
        );
        return;
      }
      if (result.data.guildId === guildId && result.data.gameId === gameId) {
        roomReady = true;
        setSnapshot(Loaded.done(result.data));
      }
    };
    const invalidate = () => {
      void client.invalidateQueries({ queryKey: ["stats", guildId, gameId] });
    };
    const receiveAccess = (message: unknown) => {
      if (!roomReady) return;
      const result = AccessSchema.safeParse(message);
      if (!result.success) {
        setAccess(null);
        setError(
          "Arcade could not verify your controller access. Reload to reconnect.",
        );
        return;
      }
      setAccess(result.data);
    };
    const connectionLost = () => {
      roomReady = false;
      setAccess(null);
      setSnapshot((previous) =>
        afterConnectionFailure(
          previous,
          "Room connection interrupted. Trying to reconnect.",
        ),
      );
    };
    const denied = (message: unknown) => {
      const reason =
        typeof message === "string" ? message : "Request was refused";
      if (roomReady) setError(reason);
      else setSnapshot(Loaded.failed(reason));
    };
    socket
      .on("connect", subscribe)
      .on("room", receive)
      .on("access", receiveAccess)
      .on("stats-changed", invalidate)
      .on("disconnect", connectionLost)
      .on("connect_error", connectionLost)
      .on("denied", denied)
      .connect();
    return () => {
      socket
        .off("connect", subscribe)
        .off("room", receive)
        .off("access", receiveAccess)
        .off("stats-changed", invalidate)
        .off("disconnect", connectionLost)
        .off("connect_error", connectionLost)
        .off("denied", denied)
        .disconnect();
    };
  }, [client, guildId, gameId, socket]);
  const connected = snapshot.status === "done" && !snapshot.fetching;
  const send = (request: RoomRequest) => {
    if (!connected || !socket.connected) return;
    setError(null);
    socket.emit("request", request);
  };
  const reconnect = () => {
    socket.disconnect().connect();
  };
  return { snapshot, connected, error, access, socket, send, reconnect };
}

export function useStats(guildId: string, gameId: GameId, playerId?: string) {
  return useQuery({
    queryKey: ["stats", guildId, gameId, playerId],
    queryFn: async ({ signal }) => {
      const query = new URLSearchParams({
        guildId,
        gameId,
        ...(playerId === undefined ? {} : { playerId }),
      });
      const response = await fetch(`/api/stats?${query}`, { signal });
      if (!response.ok) throw new Error("Could not load game statistics");
      return StatsSchema.parse(await response.json());
    },
  });
}

export async function mutate(
  path: string,
  method: "POST" | "DELETE",
  body?: unknown,
): Promise<void> {
  const response = await fetch(path, {
    method,
    headers: { "Content-Type": "application/json" },
    ...(body === undefined ? {} : { body: JSON.stringify(body) }),
  });
  if (!response.ok) {
    if (
      response.status === 409 &&
      response.headers.get("content-type")?.includes("application/json") ===
        true
    ) {
      const conflict = z
        .strictObject({
          kind: z.enum(["occupied", "save-in-use"]),
          session: SessionViewSchema,
        })
        .parse(await response.json());
      throw new SessionConflict(
        conflict.session,
        conflict.kind === "occupied"
          ? "Your voice channel already has a game running."
          : "This server’s save is already being played in another channel.",
      );
    }
    const message = await response.text();
    throw new Error(message.length > 0 ? message : "Request failed");
  }
}

export class SessionConflict extends Error {
  constructor(
    readonly session: z.infer<typeof SessionViewSchema>,
    message: string,
  ) {
    super(message);
  }
}
