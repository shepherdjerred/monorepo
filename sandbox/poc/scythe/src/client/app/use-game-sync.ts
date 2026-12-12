import { useCallback, useSyncExternalStore } from "react";
import {
  IS_STANDALONE,
  subscribeStandaloneGame,
} from "#client/app/standalone-backend.ts";
import { trpc, queryClient } from "#client/app/trpc.ts";
import { GameSseEventSchema } from "#shared/contract.ts";

export type GameSyncStatus = "idle" | "connecting" | "connected" | "error";

export type GameSyncSnapshot = {
  readonly status: GameSyncStatus;
  readonly lastSeq: number | null;
  readonly lastVersion: number | null;
};

type GameChannel = {
  snapshot: GameSyncSnapshot;
  listeners: Set<() => void>;
  source: EventSource | null;
  unsubscribe: (() => void) | null;
};

const IDLE_SNAPSHOT: GameSyncSnapshot = {
  status: "idle",
  lastSeq: null,
  lastVersion: null,
};

const CONNECTING_SNAPSHOT: GameSyncSnapshot = {
  status: "connecting",
  lastSeq: null,
  lastVersion: null,
};

const channels = new Map<string, GameChannel>();

function notifyChannel(channel: GameChannel): void {
  for (const listener of channel.listeners) {
    listener();
  }
}

function startEventSource(gameId: string, channel: GameChannel): void {
  if (typeof EventSource === "undefined") {
    return;
  }
  const source = new EventSource(
    `/api/games/${encodeURIComponent(gameId)}/events`,
  );
  channel.source = source;
  channel.snapshot = CONNECTING_SNAPSHOT;

  let opened = false;
  source.addEventListener("open", () => {
    if (opened || channel.snapshot.status === "error") {
      void queryClient.invalidateQueries(
        trpc.games.getView.queryFilter({ gameId }),
      );
      void queryClient.invalidateQueries(
        trpc.games.getLedger.queryFilter({ gameId }),
      );
    }
    opened = true;
    channel.snapshot = { ...channel.snapshot, status: "connected" };
    notifyChannel(channel);
  });

  source.addEventListener("error", () => {
    channel.snapshot = { ...channel.snapshot, status: "error" };
    notifyChannel(channel);
  });

  const handleStateMessage = (rawData: unknown): void => {
    if (typeof rawData !== "string") {
      return;
    }
    let parsedJson: unknown;
    try {
      parsedJson = JSON.parse(rawData);
    } catch {
      return;
    }
    const parsed = GameSseEventSchema.safeParse(parsedJson);
    if (!parsed.success || parsed.data.gameId !== gameId) {
      return;
    }
    channel.snapshot = {
      status: "connected",
      lastSeq: parsed.data.seq,
      lastVersion: parsed.data.version,
    };
    notifyChannel(channel);
    void queryClient.invalidateQueries(
      trpc.games.getView.queryFilter({ gameId }),
    );
    void queryClient.invalidateQueries(
      trpc.games.getLedger.queryFilter({ gameId }),
    );
  };

  source.addEventListener("state_updated", (event) => {
    handleStateMessage(event.data);
  });

  source.addEventListener("message", (event) => {
    handleStateMessage(event.data);
  });
}

function startStandaloneSync(gameId: string, channel: GameChannel): void {
  channel.snapshot = { ...channel.snapshot, status: "connected" };
  channel.unsubscribe = subscribeStandaloneGame(gameId, (event) => {
    if (event.gameId !== gameId) return;
    channel.snapshot = {
      status: "connected",
      lastSeq: event.seq,
      lastVersion: event.version,
    };
    notifyChannel(channel);
    void queryClient.invalidateQueries(
      trpc.games.getView.queryFilter({ gameId }),
    );
    void queryClient.invalidateQueries(
      trpc.games.getLedger.queryFilter({ gameId }),
    );
  });
}

function getOrCreateChannel(gameId: string): GameChannel {
  const existing = channels.get(gameId);
  if (existing !== undefined) {
    return existing;
  }
  const created: GameChannel = {
    snapshot: CONNECTING_SNAPSHOT,
    listeners: new Set(),
    source: null,
    unsubscribe: null,
  };
  channels.set(gameId, created);
  return created;
}

function noop(): void {
  // No-op cleanup when no gameId is active.
}

function getServerSnapshot(): GameSyncSnapshot {
  return IDLE_SNAPSHOT;
}

export function useGameSync(gameId: string | null): GameSyncSnapshot {
  const subscribe = useCallback(
    (onStoreChange: () => void) => {
      if (gameId === null || gameId === "") {
        return noop;
      }
      const channel = getOrCreateChannel(gameId);
      channel.listeners.add(onStoreChange);
      if (IS_STANDALONE) {
        if (channel.unsubscribe === null) {
          startStandaloneSync(gameId, channel);
        }
      } else if (channel.source === null) {
        startEventSource(gameId, channel);
      }
      return () => {
        channel.listeners.delete(onStoreChange);
        if (channel.listeners.size === 0) {
          channel.source?.close();
          channel.source = null;
          channel.unsubscribe?.();
          channel.unsubscribe = null;
          channels.delete(gameId);
        }
      };
    },
    [gameId],
  );

  const getSnapshot = useCallback(
    () =>
      gameId === null || gameId === ""
        ? IDLE_SNAPSHOT
        : (channels.get(gameId)?.snapshot ?? CONNECTING_SNAPSHOT),
    [gameId],
  );

  return useSyncExternalStore(subscribe, getSnapshot, getServerSnapshot);
}
