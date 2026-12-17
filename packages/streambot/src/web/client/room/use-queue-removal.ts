import { useEffect, useRef, useState } from "react";
import type { WebRoomPlayer } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import type { ApiFailure } from "@shepherdjerred/streambot/web/client/api.ts";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import {
  useControl,
  type Outcome,
  type Task,
} from "@shepherdjerred/streambot/web/client/use-control.ts";
import { backToFront, removeByToken } from "./queue-tasks.ts";

/** How long a removed item can still be brought back before the removal is sent. */
export const UNDO_MS = 5000;
/** How long one bulk step waits for the room stream to show the queue after its removal. */
const SETTLE_MS = 10_000;

/** The room never showed a removal's effect, so the rest were left in the queue; a Retry resumes. */
const STALLED: ApiFailure = {
  status: 0,
  code: "unavailable",
  message: "",
  reference: null,
};

export type HeldRemoval = {
  readonly tokens: readonly string[];
  /** What the Undo line says, e.g. `Removed “Instant Crush”.` */
  readonly label: string;
};

type Waiter = {
  readonly revision: string | null;
  readonly resolve: () => void;
};

/**
 * Removals the viewer can take back. A removed item is hidden at once and held for `UNDO_MS`;
 * Undo shows it again and nothing is sent. When the window closes (or another removal starts, or
 * the list goes away) the removal is sent. Each removal is pinned to its item's token and sent
 * against the revision the room shows then; a removal of several items goes back to front, one
 * at a time, and waits for the room to show each step before the next, because the server refuses
 * a positional edit made against a revision it has moved past.
 */
export function useQueueRemoval(player: WebRoomPlayer) {
  const remote = useRemote();
  const control = useControl();
  const { slot } = player;
  const [held, setHeld] = useState<HeldRemoval | null>(null);
  const [hidden, setHidden] = useState<ReadonlySet<string>>(new Set());
  const heldRef = useRef(held);
  heldRef.current = held;
  const chain = useRef<Promise<Outcome>>(
    Promise.resolve({ ok: true, message: "" }),
  );
  const waiters = useRef<Waiter[]>([]);

  const currentRevision = () =>
    remote.latestRoom()?.players.find((candidate) => candidate.slot === slot)
      ?.revision ?? null;

  // Each room update that moved the revision on releases the step waiting on it.
  useEffect(() => {
    waiters.current = waiters.current.filter((waiter) => {
      if (waiter.revision === player.revision) return true;
      waiter.resolve();
      return false;
    });
  }, [player.revision]);

  /** Resolves `true` once the room shows a revision past `revision`, or `false` after `SETTLE_MS`. */
  const settled = async (revision: string | null): Promise<boolean> => {
    if (currentRevision() !== revision) return true;
    const { promise, resolve } = Promise.withResolvers<boolean>();
    const timer = setTimeout(() => {
      resolve(false);
    }, SETTLE_MS);
    waiters.current.push({
      revision,
      resolve: () => {
        clearTimeout(timer);
        resolve(true);
      },
    });
    return await promise;
  };

  const show = (tokens: readonly string[]) => {
    setHidden((previous) => {
      const next = new Set(previous);
      for (const token of tokens) next.delete(token);
      return next;
    });
  };

  const hide = (tokens: readonly string[]) => {
    setHidden((previous) => new Set([...previous, ...tokens]));
  };

  const removeAll = async (
    tokens: readonly string[],
    signal: AbortSignal,
  ): Promise<Outcome> => {
    hide(tokens);
    const queue =
      remote.latestRoom()?.players.find((candidate) => candidate.slot === slot)
        ?.queue ?? [];
    const ordered = backToFront(tokens, queue);
    for (const [index, token] of ordered.entries()) {
      const removal = await removeByToken(remote, slot, token, signal);
      if (removal.kind === "gone") continue;
      if (!removal.outcome.ok) {
        show(ordered.slice(index));
        return removal.outcome;
      }
      // A step the room never shows would leave the next one on a stale revision, which the server
      // refuses after earlier items are gone: stop here and keep the rest in the list.
      if (index < ordered.length - 1 && !(await settled(removal.revision))) {
        show(ordered.slice(index + 1));
        return { ok: false, failure: STALLED };
      }
    }
    return { ok: true, message: "" };
  };

  /** One removal after another: a later one never interleaves with an earlier one's steps. */
  const taskFor =
    (tokens: readonly string[]): Task =>
    async (signal) => {
      const previous = chain.current;
      const run = (async () => {
        await previous;
        return await removeAll(tokens, signal);
      })();
      chain.current = run;
      return await run;
    };

  const commit = (tokens: readonly string[]) => {
    control.run(taskFor(tokens));
  };
  // Timers and teardown run after later renders; they use the latest closures through refs.
  const latest = useRef({ commit, taskFor });
  latest.current = { commit, taskFor };

  useEffect(() => {
    if (held === null) return;
    const timer = setTimeout(() => {
      setHeld(null);
      latest.current.commit(held.tokens);
    }, UNDO_MS);
    return () => {
      clearTimeout(timer);
    };
  }, [held]);

  // Leaving the page sends what is still held rather than dropping it.
  useEffect(
    () => () => {
      const pending = heldRef.current;
      if (pending !== null)
        void latest.current.taskFor(pending.tokens)(
          new AbortController().signal,
        );
    },
    [],
  );

  return {
    control,
    held,
    hidden,
    /** Hides `tokens` now and sends their removal once the Undo window closes. */
    hold: (tokens: readonly string[], label: string) => {
      if (tokens.length === 0) return;
      const previous = heldRef.current;
      if (previous !== null) commit(previous.tokens);
      hide(tokens);
      setHeld({ tokens, label });
    },
    undo: () => {
      const pending = heldRef.current;
      if (pending === null) return;
      show(pending.tokens);
      setHeld(null);
    },
  };
}
