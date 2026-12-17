import type { WebRoomPlayer } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { useRef, useState, type DragEvent } from "react";
import { SaveQueueDialog } from "@shepherdjerred/streambot/web/client/playlists/save-queue-dialog.tsx";
import { ConfirmButton } from "./confirm-button.tsx";
import { ControlStatus } from "@shepherdjerred/streambot/web/client/control-status.tsx";
import { playerTask, queueTask } from "./player-task.ts";
import { QueueEntry, type QueueDrag, type QueueItem } from "./queue-entry.tsx";
import { useQueueRemoval } from "./use-queue-removal.ts";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import {
  useControl,
  useControlGroup,
} from "@shepherdjerred/streambot/web/client/use-control.ts";

/** Where a dragged row came from: its place and token in the list it was dragged in. */
type Dragging = { readonly position: number; readonly token: string };

function itemsLabel(count: number): string {
  return String(count) + (count === 1 ? " item" : " items");
}

/**
 * A player's "Up next" list: Shuffle and Clear for the whole queue, Select for removing several,
 * and per row a thumbnail, a drag handle, Move up and down, and Play now, Play next and Remove.
 * A removal hides the row at once and offers Undo before it is sent.
 */
export function QueueList(props: { player: WebRoomPlayer }) {
  const remote = useRemote();
  const { player } = props;
  const group = useControlGroup({
    shuffle: useControl(),
    clear: useControl(),
    edit: useControl(),
  });
  const removal = useQueueRemoval(player);
  const [saving, setSaving] = useState(false);
  const [selecting, setSelecting] = useState(false);
  const [selected, setSelected] = useState<ReadonlySet<string>>(new Set());
  const [over, setOver] = useState<number | null>(null);
  const dragging = useRef<Dragging | null>(null);
  const count = player.queue.length;
  const shown = player.queue
    .map((item, index) => ({ item, position: index + 1 }))
    .filter(
      (entry) =>
        entry.item.token === undefined || !removal.hidden.has(entry.item.token),
    );
  const chosen = shown.flatMap((entry) =>
    entry.item.token !== undefined && selected.has(entry.item.token)
      ? [entry.item.token]
      : [],
  );
  const remove = (item: QueueItem, position: number) => {
    if (item.token === undefined) {
      // Without a token the item cannot be found again later, so it is removed now.
      group.start(
        "edit",
        queueTask(
          remote,
          player.slot,
          { action: "remove", position },
          { revision: player.revision, token: undefined },
        ),
      );
      return;
    }
    removal.hold([item.token], "Removed “" + item.title + "”.");
  };
  const dragFor = (item: QueueItem, position: number): QueueDrag => ({
    // The server moves to the target's final place: a row dragged down lands after the target.
    over:
      over !== position || dragging.current === null
        ? null
        : dragging.current.position < position
          ? "after"
          : "before",
    onStart: (event: DragEvent<HTMLElement>) => {
      if (item.token === undefined) return;
      dragging.current = { position, token: item.token };
      event.dataTransfer.effectAllowed = "move";
      event.dataTransfer.setData("text/plain", item.title);
      const row = event.currentTarget.closest("li");
      if (row !== null) event.dataTransfer.setDragImage(row, 16, 16);
    },
    onOver: (event) => {
      if (dragging.current === null) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "move";
      setOver(position);
    },
    onLeave: () => {
      setOver((current) => (current === position ? null : current));
    },
    onDrop: (event) => {
      event.preventDefault();
      const from = dragging.current;
      dragging.current = null;
      setOver(null);
      if (from === null || from.position === position) return;
      group.start(
        "edit",
        queueTask(
          remote,
          player.slot,
          { action: "move", from: from.position, to: position },
          { revision: player.revision, token: from.token },
        ),
      );
    },
    onEnd: () => {
      dragging.current = null;
      setOver(null);
    },
  });
  const stopSelecting = () => {
    setSelecting(false);
    setSelected(new Set());
  };
  return (
    <section className="queue" aria-label="Up next">
      <div className="queue-head">
        <h3 className="queue-heading">
          Up next <span className="muted numeric">({shown.length})</span>
        </h3>
        <div className="queue-head-actions">
          {selecting ? (
            <>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                disabled={chosen.length === 0}
                onClick={() => {
                  removal.hold(
                    chosen,
                    "Removed " + itemsLabel(chosen.length) + ".",
                  );
                  stopSelecting();
                }}
              >
                {chosen.length === 0
                  ? "Remove"
                  : "Remove " + String(chosen.length)}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-small"
                onClick={stopSelecting}
              >
                Done
              </button>
            </>
          ) : (
            <>
              {remote.room?.capabilities.playlists === true &&
                (count > 0 || player.current !== null) && (
                  <button
                    type="button"
                    className="btn btn-ghost btn-small"
                    onClick={() => {
                      setSaving(true);
                    }}
                  >
                    Save as playlist
                  </button>
                )}
              {shown.length > 1 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  aria-label="Select items to remove"
                  onClick={() => {
                    setSelecting(true);
                  }}
                >
                  Select
                </button>
              )}
              {count > 1 && (
                <button
                  type="button"
                  className="btn btn-ghost btn-small"
                  aria-busy={group.controls.shuffle.pending}
                  disabled={group.controls.shuffle.pending}
                  onClick={() => {
                    group.start(
                      "shuffle",
                      playerTask(remote, player.slot, { action: "shuffle" }),
                    );
                  }}
                >
                  Shuffle
                </button>
              )}
              {count > 0 && (
                <ConfirmButton
                  label="Clear the queue"
                  confirm="Clear"
                  className="btn btn-ghost btn-small"
                  pending={group.controls.clear.pending}
                  onConfirm={() => {
                    group.start(
                      "clear",
                      playerTask(remote, player.slot, { action: "clear" }),
                    );
                  }}
                >
                  Clear
                </ConfirmButton>
              )}
            </>
          )}
        </div>
      </div>
      <ControlStatus surface="rail" control={group.status} />
      <ControlStatus surface="rail" control={removal.control} />
      <div className="queue-undo" role="status">
        {removal.held !== null && (
          <>
            <span>{removal.held.label}</span>
            <button
              type="button"
              className="btn btn-ghost btn-small"
              onClick={removal.undo}
            >
              Undo
            </button>
          </>
        )}
      </div>
      {saving && (
        <SaveQueueDialog
          slot={player.slot}
          onClose={() => {
            setSaving(false);
          }}
        />
      )}
      {shown.length === 0 ? (
        <p className="queue-empty">Nothing queued.</p>
      ) : (
        <ol className="queue-items">
          {shown.map(({ item, position }, index) => (
            <QueueEntry
              key={item.token ?? String(position) + item.title}
              slot={player.slot}
              revision={player.revision}
              item={item}
              position={position}
              number={index + 1}
              count={count}
              selecting={selecting}
              selected={item.token !== undefined && selected.has(item.token)}
              onSelected={(value) => {
                const token = item.token;
                if (token === undefined) return;
                setSelected((previous) => {
                  const next = new Set(previous);
                  if (value) next.add(token);
                  else next.delete(token);
                  return next;
                });
              }}
              onRemove={() => {
                remove(item, position);
              }}
              drag={dragFor(item, position)}
            />
          ))}
        </ol>
      )}
    </section>
  );
}
