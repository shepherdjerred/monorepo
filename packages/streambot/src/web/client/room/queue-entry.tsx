import type { DragEvent } from "react";
import type { WebRoomPlayer } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { ControlStatus } from "@shepherdjerred/streambot/web/client/control-status.tsx";
import { Artwork } from "@shepherdjerred/streambot/web/client/media/artwork.tsx";
import type { MediaItem } from "@shepherdjerred/streambot/web/client/media/row-model.ts";
import {
  RowMenu,
  type MenuItem,
} from "@shepherdjerred/streambot/web/client/media/row-menu.tsx";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import { useControl } from "@shepherdjerred/streambot/web/client/use-control.ts";
import { queueTask, type QueueEdit } from "./player-task.ts";
import { formatTime } from "./position.ts";
import { playNowTask } from "./queue-tasks.ts";

export type QueueItem = WebRoomPlayer["queue"][number];

/** The thumbnail of a queued item: its artwork, or the glyph of its kind of media. */
export function queueArtwork(
  item: QueueItem,
): Pick<MediaItem, "artworkUrl" | "sportsArtwork" | "kind" | "badge"> {
  const kind: MediaItem["kind"] =
    item.sportsArtwork === undefined
      ? item.mediaKind === "music" || item.music === true
        ? "song"
        : "video"
      : "live";
  return {
    kind,
    ...(item.artworkUrl === undefined ? {} : { artworkUrl: item.artworkUrl }),
    ...(item.sportsArtwork === undefined
      ? {}
      : { sportsArtwork: item.sportsArtwork }),
    ...(item.badge === undefined ? {} : { badge: item.badge }),
  };
}

/** Dragging a row by its handle; the list owns where it is dropped. */
export type QueueDrag = {
  /** Where a dropped row would land relative to this one, while it is the drop target. */
  readonly over: "before" | "after" | null;
  readonly onStart: (event: DragEvent<HTMLElement>) => void;
  readonly onOver: (event: DragEvent<HTMLLIElement>) => void;
  readonly onLeave: () => void;
  readonly onDrop: (event: DragEvent<HTMLLIElement>) => void;
  readonly onEnd: () => void;
};

/**
 * One queued item: its thumbnail, a drag handle, Move up and Move down for keyboards, and a `⋯`
 * menu with Play now, Play next and Remove. In Select mode the controls give way to a checkbox.
 * Each edit is pinned to the list this row was drawn from: its revision and this item's token.
 */
export function QueueEntry(props: {
  slot: number;
  revision: string | null;
  item: QueueItem;
  /** The item's place in the server's queue; edits name it. */
  position: number;
  /** The number shown beside it, counting only the rows still shown. */
  number: number;
  count: number;
  selecting: boolean;
  selected: boolean;
  onSelected: (selected: boolean) => void;
  onRemove: () => void;
  drag: QueueDrag;
}) {
  const remote = useRemote();
  const control = useControl();
  const { position, item } = props;
  const click = { revision: props.revision, token: item.token };
  const edit = (change: QueueEdit) => {
    control.run(queueTask(remote, props.slot, change, click));
  };
  const move = (to: number) => {
    edit({ action: "move", from: position, to });
  };
  const detail = [
    item.subtitle,
    item.requester?.name,
    item.durationSeconds === null
      ? undefined
      : formatTime(item.durationSeconds),
  ]
    .filter((part) => part !== undefined)
    .join(" · ");
  const menu: MenuItem[] = [
    {
      key: "now",
      label: "Play now",
      onSelect: () => {
        if (!control.pending)
          control.run(playNowTask(remote, props.slot, position, click));
      },
    },
    ...(position === 1
      ? []
      : [
          {
            key: "next",
            label: "Play next",
            onSelect: () => {
              if (!control.pending) move(1);
            },
          },
        ]),
    {
      key: "remove",
      label: "Remove",
      separatorBefore: true,
      onSelect: props.onRemove,
    },
  ];
  return (
    <li
      className={
        "queue-item" +
        (props.drag.over === null ? "" : " queue-item-over-" + props.drag.over)
      }
      aria-busy={control.pending}
      onDragOver={props.drag.onOver}
      onDragLeave={props.drag.onLeave}
      onDrop={props.drag.onDrop}
    >
      {props.selecting ? (
        <input
          type="checkbox"
          className="queue-check"
          aria-label={"Select " + item.title}
          disabled={item.token === undefined}
          checked={props.selected}
          onChange={(event) => {
            props.onSelected(event.target.checked);
          }}
        />
      ) : (
        <span
          className="queue-handle"
          aria-hidden="true"
          draggable={item.token !== undefined}
          title="Drag to reorder"
          onDragStart={props.drag.onStart}
          onDragEnd={props.drag.onEnd}
        >
          ⋮⋮
        </span>
      )}
      <Artwork item={queueArtwork(item)} shape="thumb" />
      <span className="queue-text">
        <span className="queue-title">
          <span className="queue-number numeric" aria-hidden="true">
            {props.number}.{" "}
          </span>
          {item.title}
        </span>
        <span className="queue-detail">{detail}</span>
      </span>
      {!props.selecting && (
        <span className="queue-actions">
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-small"
            aria-label={`Move ${item.title} up`}
            disabled={position === 1 || control.pending}
            onClick={() => {
              move(position - 1);
            }}
          >
            <span aria-hidden="true">↑</span>
          </button>
          <button
            type="button"
            className="btn btn-ghost btn-icon btn-small"
            aria-label={`Move ${item.title} down`}
            disabled={position === props.count || control.pending}
            onClick={() => {
              move(position + 1);
            }}
          >
            <span aria-hidden="true">↓</span>
          </button>
          <RowMenu
            label={"More for " + item.title}
            items={menu}
            pending={control.pending}
          />
        </span>
      )}
      <ControlStatus
        surface="rail"
        className="queue-status"
        control={control}
      />
    </li>
  );
}
