import type { Hono } from "hono";
import { streamSSE } from "hono/streaming";
import type { GameSseEvent } from "#shared/contract.ts";

const DEFAULT_HEARTBEAT_MS = 15_000;

type GameListener = (event: GameSseEvent) => void;

export type GameSseHub = {
  readonly publish: (event: GameSseEvent) => void;
  readonly subscribe: (gameId: string, listener: GameListener) => () => void;
  readonly subscriberCount: (gameId?: string) => number;
};

export function createGameSseHub(): GameSseHub {
  const channels = new Map<string, Set<GameListener>>();

  return {
    publish(event) {
      const listeners = channels.get(event.gameId);
      if (listeners === undefined) return;
      for (const listener of listeners) {
        listener(event);
      }
    },
    subscribe(gameId, listener) {
      let set = channels.get(gameId);
      if (set === undefined) {
        set = new Set();
        channels.set(gameId, set);
      }
      set.add(listener);
      return () => {
        const current = channels.get(gameId);
        if (current === undefined) return;
        current.delete(listener);
        if (current.size === 0) {
          channels.delete(gameId);
        }
      };
    },
    subscriberCount(gameId) {
      if (gameId !== undefined) {
        return channels.get(gameId)?.size ?? 0;
      }
      let total = 0;
      for (const set of channels.values()) {
        total += set.size;
      }
      return total;
    },
  };
}

function createWaiter(heartbeatMs: number) {
  let wakeUp: (() => void) | undefined;
  return {
    wake: () => wakeUp?.(),
    idle: () =>
      new Promise<void>((resolve) => {
        const timer = setTimeout(() => {
          wakeUp?.();
        }, heartbeatMs);
        wakeUp = () => {
          clearTimeout(timer);
          wakeUp = undefined;
          resolve();
        };
      }),
  };
}

export function registerGameSseRoute(
  app: Hono,
  hub: GameSseHub,
  options?: { readonly heartbeatMs?: number },
): void {
  const heartbeatMs = options?.heartbeatMs ?? DEFAULT_HEARTBEAT_MS;

  app.get("/api/games/:gameId/events", (c) => {
    const gameId = c.req.param("gameId");
    return streamSSE(c, async (stream) => {
      const queue: GameSseEvent[] = [];
      let open = true;
      const isOpen = () => open && !stream.aborted;
      const waiter = createWaiter(heartbeatMs);
      const close = () => {
        open = false;
        waiter.wake();
      };

      const unsubscribe = hub.subscribe(gameId, (event) => {
        queue.push(event);
        waiter.wake();
      });

      stream.onAbort(() => {
        unsubscribe();
        close();
      });

      try {
        await stream.write(": connected\n\n");
        let first = true;
        while (isOpen()) {
          const event = queue.shift();
          if (event === undefined) {
            await waiter.idle();
            if (queue.length > 0 || !isOpen()) continue;
            await stream.write(": heartbeat\n\n");
            continue;
          }
          await stream.writeSSE({
            event: event.type,
            data: JSON.stringify(event),
            id: String(event.seq),
            ...(first ? { retry: 3000 } : {}),
          });
          first = false;
        }
      } finally {
        unsubscribe();
        close();
      }
    });
  });
}
