import type { ApiFailure } from "@shepherdjerred/streambot/web/client/api.ts";
import { playerCommand } from "@shepherdjerred/streambot/web/client/commands.ts";
import {
  NO_VOICE,
  type Remote,
} from "@shepherdjerred/streambot/web/client/remote.tsx";
import type {
  Outcome,
  Task,
} from "@shepherdjerred/streambot/web/client/use-control.ts";
import { playerTask, queueTask, type QueueClick } from "./player-task.ts";

const GONE: ApiFailure = {
  status: 0,
  code: "no_session",
  message: "",
  reference: null,
};

/**
 * Play now: the clicked item moves to the front (pinned to the list it was clicked in, like every
 * positional edit), and only once that move succeeded is the current item skipped. The skip names
 * the item playing now, so a click on an item that finished meanwhile skips nothing else.
 */
export function playNowTask(
  remote: Remote,
  slot: number,
  position: number,
  click: QueueClick,
): Task {
  const move =
    position > 1
      ? queueTask(
          remote,
          slot,
          { action: "move", from: position, to: 1 },
          click,
        )
      : null;
  return async (signal) => {
    // Pinned before the move: the skip must name the item playing now, not whatever has started
    // by the time the move returns.
    const playing = remote
      .latestRoom()
      ?.players.find((candidate) => candidate.slot === slot)?.current;
    const skip = playerTask(
      remote,
      slot,
      { action: "skip" },
      playing === undefined ? {} : { pinned: { current: playing } },
    );
    if (move !== null) {
      const moved = await move(signal);
      if (!moved.ok) return moved;
    }
    return await skip(signal);
  };
}

/** The outcome of removing one item by token, and the revision the request was made against. */
export type TokenRemoval =
  | { readonly kind: "gone" }
  | {
      readonly kind: "sent";
      readonly outcome: Outcome;
      readonly revision: string | null;
    };

/**
 * Removes the queued item that carries `token`, wherever it is now. A deferred removal (the Undo
 * window, or one step of a bulk removal) runs after the list it was chosen from has moved on, so it
 * is pinned to the item's token rather than to a position, and sent against the current revision.
 * An item that is no longer queued has nothing left to remove.
 */
export async function removeByToken(
  remote: Remote,
  slot: number,
  token: string,
  signal: AbortSignal,
): Promise<TokenRemoval> {
  const target = remote.latestTarget();
  if (target === null)
    return {
      kind: "sent",
      outcome: { ok: false, failure: NO_VOICE },
      revision: null,
    };
  const player = remote
    .latestRoom()
    ?.players.find((candidate) => candidate.slot === slot);
  if (player === undefined)
    return {
      kind: "sent",
      outcome: { ok: false, failure: GONE },
      revision: null,
    };
  const index = player.queue.findIndex((item) => item.token === token);
  if (index === -1) return { kind: "gone" };
  const result = await remote.send(
    playerCommand(target, player, { action: "remove", position: index + 1 }),
    signal,
  );
  return {
    kind: "sent",
    outcome: result.ok
      ? { ok: true, message: "" }
      : { ok: false, failure: result.failure },
    revision: player.revision,
  };
}

/** Bulk removals run from the back of the queue forward, so earlier positions do not shift. */
export function backToFront(
  tokens: readonly string[],
  queue: readonly { readonly token?: string | undefined }[],
): string[] {
  const position = (token: string) =>
    queue.findIndex((item) => item.token === token);
  return tokens.toSorted((a, b) => position(b) - position(a));
}
