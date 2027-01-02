import { useEffect, useState, useSyncExternalStore } from "react";
import { ConfirmButton } from "./confirm-button.tsx";
import type { WebRoomPlayer } from "@shepherdjerred/streambot/web/shared/contracts.ts";
import { ControlStatus } from "@shepherdjerred/streambot/web/client/control-status.tsx";
import { playerTask } from "./player-task.ts";
import { formatTime, playbackPosition } from "./position.ts";
import { useRemote } from "@shepherdjerred/streambot/web/client/remote.tsx";
import {
  useControl,
  useControlGroup,
  type Control,
} from "@shepherdjerred/streambot/web/client/use-control.ts";

/** How long a slider rests before its value is sent, so a drag is one command. */
const SETTLE_MS = 350;

/** The current time, ticking each second while `active`. */
function useNow(active: boolean): number {
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => {
      setNow(Date.now());
    }, 1000);
    return () => {
      clearInterval(timer);
    };
  }, [active]);
  return now;
}

/** Seconds a seek may differ from the room's position and still count as shown. */
const SEEK_TOLERANCE_S = 2;

type SettledDraft = { readonly value: number; readonly sent: boolean };

function createSettledDraftStore() {
  let draft: SettledDraft | null = null;
  let seen: {
    readonly shown: boolean;
    readonly status: Control["state"]["status"];
    readonly sample: number;
  } | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let onSettle: ((value: number) => void) | undefined;
  const listeners = new Set<() => void>();
  const emit = () => {
    for (const listener of listeners) listener();
  };
  const clearTimer = () => {
    if (timer !== null) {
      clearTimeout(timer);
      timer = null;
    }
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
        if (listeners.size === 0) clearTimer();
      };
    },
    getSnapshot: () => draft,
    setDraft: (value: number) => {
      clearTimer();
      draft = { value, sent: false };
      emit();
      timer = setTimeout(() => {
        timer = null;
        if (draft === null || draft.sent) return;
        const settledValue = draft.value;
        draft = { value: settledValue, sent: true };
        emit();
        onSettle?.(settledValue);
      }, SETTLE_MS);
    },
    sync: (next: {
      readonly shown: boolean;
      readonly status: Control["state"]["status"];
      readonly sample: number;
      readonly onSettle: (value: number) => void;
    }) => {
      onSettle = next.onSettle;
      const previous = seen;
      seen = { shown: next.shown, status: next.status, sample: next.sample };
      if (previous === null || draft?.sent !== true) return;
      const outcomeChanged =
        previous.shown !== next.shown || previous.status !== next.status;
      const sampleChanged = previous.sample !== next.sample;
      if (!outcomeChanged && !sampleChanged) return;
      const resolved =
        outcomeChanged && (next.shown || next.status === "failed");
      const superseded = sampleChanged && next.status !== "pending";
      if (resolved || superseded) {
        draft = null;
        emit();
      }
    },
  };
}

/**
 * A range input whose value is sent once the viewer stops moving it. The draft stays on screen
 * until the room shows the sent value (`shows`), so the thumb does not jump back first. A failed
 * command drops it at once, since that value never applied; so does a new snapshot (`sample`)
 * after the command finished, when something else changed the value in between.
 */
function useSettledValue(input: {
  control: Control;
  shows: (value: number) => boolean;
  sample: number;
  onSettle: (value: number) => void;
}) {
  const [store] = useState(createSettledDraftStore);
  const draft = useSyncExternalStore(
    store.subscribe,
    store.getSnapshot,
    () => null,
  );
  const status = input.control.state.status;
  const shown = draft?.sent === true && input.shows(draft.value);
  useEffect(() => {
    store.sync({
      shown,
      status,
      sample: input.sample,
      onSettle: input.onSettle,
    });
  }, [input.onSettle, input.sample, shown, status, store]);
  return [draft?.value ?? null, store.setDraft] as const;
}

/** Position and seek. Live sports and unknown durations show time but cannot seek. */
export function Timeline(props: { player: WebRoomPlayer }) {
  const remote = useRemote();
  const { player } = props;
  const control = useControl();
  const streaming = player.state === "streaming" && !player.paused;
  const now = useNow(streaming);
  const clock = remote.view?.clock ?? { serverTime: now, receivedAt: now };
  const position = playbackPosition(player, clock, now);
  const duration = player.current?.durationSeconds ?? null;
  const [draft, setDraft] = useSettledValue({
    control,
    shows: (seconds) =>
      position !== null && Math.abs(position - seconds) <= SEEK_TOLERANCE_S,
    sample: player.positionAt,
    onSettle: (seconds) => {
      control.run(playerTask(remote, player.slot, { action: "seek", seconds }));
    },
  });
  const shown = draft ?? position;
  const seekable = duration !== null && !player.restrictedLive;
  return (
    <div className="timeline">
      <span className="numeric">{formatTime(shown)}</span>
      {seekable ? (
        <input
          type="range"
          className="slider"
          aria-label="Seek"
          aria-valuetext={formatTime(shown) + " of " + formatTime(duration)}
          min={0}
          max={Math.max(1, Math.round(duration))}
          step={1}
          value={Math.round(shown ?? 0)}
          onChange={(event) => {
            setDraft(Number(event.target.value));
          }}
        />
      ) : (
        <span className="timeline-live">
          {player.restrictedLive ? "Live" : ""}
        </span>
      )}
      <span className="numeric">{formatTime(duration)}</span>
      <ControlStatus
        surface="rail"
        className="timeline-status"
        control={control}
      />
    </div>
  );
}

const LOOP_NEXT = { off: "track", track: "queue", queue: "off" } as const;
const LOOP_LABEL = {
  off: "Repeat is off",
  track: "Repeating this item",
  queue: "Repeating the queue",
};
const LOOP_MARK = { off: "", track: "1", queue: "all" };

function loopMode(value: string): keyof typeof LOOP_NEXT {
  return value === "track" || value === "queue" ? value : "off";
}

type ControlKey = "pause" | "skip" | "stop" | "volume" | "loop";

/**
 * One dense row per card: pause or resume (when the server allows it), skip, stop (confirmed in
 * place), volume, repeat, and subtitles for videos. Each control keeps its own pending state; the
 * row reports on one shared line.
 */
export function PlayerControls(props: {
  player: WebRoomPlayer;
  onSubtitles: () => void;
}) {
  const remote = useRemote();
  const { player } = props;
  const group = useControlGroup<ControlKey>({
    pause: useControl(),
    skip: useControl(),
    stop: useControl(),
    volume: useControl(),
    loop: useControl(),
  });
  const [draft, setDraft] = useSettledValue({
    control: group.controls.volume,
    shows: (percent) => player.volume === percent,
    sample: player.volume,
    onSettle: (percent) => {
      group.start(
        "volume",
        playerTask(remote, player.slot, { action: "volume", percent }),
      );
    },
  });
  const canPause = remote.room?.capabilities.pause === true;
  const idle = player.current === null;
  const volume = draft ?? player.volume;
  const loop = loopMode(player.loop);
  const video = player.current?.mediaKind === "video";
  const icon = (
    key: "pause" | "skip",
    label: string,
    glyph: string,
    action: Parameters<typeof playerTask>[2],
  ) => (
    <button
      type="button"
      className="btn btn-icon"
      aria-label={label}
      title={label}
      aria-busy={group.controls[key].pending}
      disabled={idle || group.controls[key].pending}
      onClick={() => {
        group.start(key, playerTask(remote, player.slot, action));
      }}
    >
      <span aria-hidden="true">{glyph}</span>
    </button>
  );
  return (
    <div className="controls">
      <div className="controls-row">
        {canPause &&
          (player.paused
            ? icon("pause", "Resume", "▶", { action: "resume" })
            : icon("pause", "Pause", "❚❚", { action: "pause" }))}
        {icon("skip", "Skip to the next item", "⏭", { action: "skip" })}
        <ConfirmButton
          label="Stop and clear this player"
          confirm="Stop"
          className="btn btn-icon"
          pending={group.controls.stop.pending}
          onConfirm={() => {
            group.start(
              "stop",
              playerTask(remote, player.slot, { action: "stop" }),
            );
          }}
        >
          <span aria-hidden="true">■</span>
        </ConfirmButton>
        <label className="volume" title={"Volume " + String(volume) + "%"}>
          <span className="visually-hidden">Volume</span>
          <input
            type="range"
            className="slider"
            min={0}
            max={200}
            step={5}
            value={volume}
            aria-valuetext={String(volume) + "%"}
            onChange={(event) => {
              setDraft(Number(event.target.value));
            }}
          />
        </label>
        <button
          type="button"
          className="btn btn-icon btn-mode"
          aria-label={LOOP_LABEL[loop] + ". Change repeat"}
          title={LOOP_LABEL[loop]}
          aria-pressed={loop !== "off"}
          aria-busy={group.controls.loop.pending}
          disabled={group.controls.loop.pending}
          onClick={() => {
            group.start(
              "loop",
              playerTask(remote, player.slot, {
                action: "loop",
                mode: LOOP_NEXT[loop],
              }),
            );
          }}
        >
          <span aria-hidden="true">↻</span>
          <span className="btn-mark" aria-hidden="true">
            {LOOP_MARK[loop]}
          </span>
        </button>
        {player.transport === "watch" && video && (
          <button
            type="button"
            className="btn btn-icon"
            aria-label="CC subtitles"
            title="Subtitles"
            onClick={props.onSubtitles}
          >
            <span aria-hidden="true">CC</span>
          </button>
        )}
      </div>
      <ControlStatus surface="rail" control={group.status} />
    </div>
  );
}
