import { useRef, useState } from "react";
import type { GameId } from "@arcade/common/catalog.ts";
import {
  neutralController,
  type ControllerState,
} from "@arcade/common/protocol.ts";
import { PressButton } from "@shepherdjerred/discord-plays-web/controller/press-button.tsx";
import { mergeControls } from "./input/merge.ts";
import { AnalogStick } from "./input/analog-stick.tsx";
import { ControlSettings } from "./input/control-settings.tsx";
import { useInputProfile } from "./input/profiles.ts";
import { usePhysicalControls } from "./input/use-physical-controls.ts";

type Button = ControllerState["buttons"][number];

export function Controller({
  enabled,
  send,
  game,
}: {
  readonly enabled: boolean;
  readonly send: (state: ControllerState) => void;
  readonly game: Exclude<GameId, "emerald">;
}) {
  const n64 = game === "mk64";
  const input = useInputSetup(game);
  const active = enabled && !input.open;
  const held = useRef(new Set<Button>());
  const touch = useRef<ControllerState>(neutralController);
  const physical = useRef<ControllerState>(neutralController);
  const [pressed, setPressed] = useState<ReadonlySet<Button>>(new Set());
  const publish = () => {
    const state = mergeControls(
      physical.current,
      { ...touch.current, buttons: [...held.current] },
      neutralController,
    );
    send({ ...state, independentTriggers: !n64 });
    setPressed(new Set(state.buttons));
  };
  usePhysicalControls({
    game,
    ...input,
    enabled: active,
    reset: () => {
      held.current.clear();
      touch.current = neutralController;
    },
    state: (state) => {
      physical.current = state;
      publish();
    },
  });
  const press = (code: string) => {
    const button = buttonCode(code);
    if (active && button !== undefined) {
      held.current.add(button);
      if (button === "l" || button === "r")
        touch.current = {
          ...touch.current,
          [button === "l" ? "triggerL" : "triggerR"]: 1,
        };
      publish();
    }
  };
  const release = (code: string) => {
    const button = buttonCode(code);
    if (button !== undefined) {
      held.current.delete(button);
      if (button === "l" || button === "r")
        touch.current = {
          ...touch.current,
          [button === "l" ? "triggerL" : "triggerR"]: 0,
        };
      publish();
    }
  };
  const releaseTrigger = (side: "l" | "r") => {
    touch.current = {
      ...touch.current,
      [side === "l" ? "triggerL" : "triggerR"]: 0,
    };
    publish();
  };
  const button = (code: Button, label: string) => (
    <PressButton
      key={code}
      code={code}
      pressed={pressed.has(code)}
      onPress={press}
      onRelease={release}
      ariaLabel={label}
      className={`control-button control-${code}`}
      disabled={!active}
    >
      {label}
    </PressButton>
  );
  return (
    <div className="controller">
      <div className="shoulder-controls">
        {button("l", "L")}
        {button("start", "START")}
        {button("r", "R")}
      </div>
      <div className="controller-body">
        <AnalogStick
          label="Control stick"
          x={touch.current.stickX}
          y={touch.current.stickY}
          disabled={!active}
          change={(x, y) => {
            touch.current = { ...touch.current, stickX: x, stickY: y };
            publish();
          }}
        />
        <div className="dpad">
          {button("up", "↑")}
          {button("left", "←")}
          {button("down", "↓")}
          {button("right", "→")}
        </div>
        <div className="action-buttons">
          {button("a", "A")}
          {button("b", "B")}
          {!n64 && button("x", "X")}
          {!n64 && button("y", "Y")}
          {button("z", "Z")}
        </div>
        {!n64 && (
          <AnalogStick
            label="C-stick"
            x={touch.current.cStickX}
            y={touch.current.cStickY}
            disabled={!active}
            change={(x, y) => {
              touch.current = { ...touch.current, cStickX: x, cStickY: y };
              publish();
            }}
          />
        )}
        {n64 && (
          <div className="dpad cstick">
            {button("c-up", "C↑")}
            {button("c-left", "C←")}
            {button("c-down", "C↓")}
            {button("c-right", "C→")}
          </div>
        )}
      </div>
      {!n64 && (
        <div className="analog-triggers">
          {(["l", "r"] as const).map((side) => (
            <label key={side}>
              Analog {side.toUpperCase()}
              <input
                type="range"
                min={0}
                max={1}
                step={0.01}
                value={touch.current[side === "l" ? "triggerL" : "triggerR"]}
                disabled={!active}
                onPointerUp={() => {
                  releaseTrigger(side);
                }}
                onPointerCancel={() => {
                  releaseTrigger(side);
                }}
                onBlur={() => {
                  releaseTrigger(side);
                }}
                onChange={(event) => {
                  touch.current = {
                    ...touch.current,
                    [side === "l" ? "triggerL" : "triggerR"]: Number(
                      event.target.value,
                    ),
                  };
                  publish();
                }}
              />
            </label>
          ))}
        </div>
      )}
      <ControlSettings game={game} {...input} />
    </div>
  );
}

function buttonCode(code: string): Button | undefined {
  return buttons.find((button) => button === code);
}

const buttons: readonly Button[] = [
  "a",
  "b",
  "x",
  "y",
  "z",
  "l",
  "r",
  "start",
  "up",
  "down",
  "left",
  "right",
  "c-up",
  "c-down",
  "c-left",
  "c-right",
];

export function SharedController({
  enabled,
  send,
}: {
  readonly enabled: boolean;
  readonly send: (command: string) => void;
}) {
  const input = useInputSetup("emerald");
  const active = enabled && !input.open;
  usePhysicalControls({
    game: "emerald",
    ...input,
    enabled: active,
    tap: send,
  });
  const [command, setCommand] = useState("");
  const tap = (code: string, label: string, className: string) => (
    <button
      type="button"
      className={className}
      disabled={!active}
      onClick={() => {
        send(code);
      }}
    >
      {label}
    </button>
  );
  return (
    <div className="controller shared-controller">
      <p>Everyone in voice shares this adventure. Each press is a tap.</p>
      <div className="gba-console">
        <div className="gba-shoulders">
          {tap("lb", "L", "gba-shoulder")}
          {tap("rb", "R", "gba-shoulder")}
        </div>
        <div className="gba-body">
          <div className="gba-dpad" role="group" aria-label="Directional pad">
            {tap("up", "↑", "gba-up")}
            {tap("left", "←", "gba-left")}
            {tap("right", "→", "gba-right")}
            {tap("down", "↓", "gba-down")}
          </div>
          <div className="gba-system">
            {tap("select", "SELECT", "gba-system-button")}
            {tap("start", "START", "gba-system-button")}
          </div>
          <div className="gba-actions">
            {tap("b", "B", "gba-b")}
            {tap("a", "A", "gba-a")}
          </div>
        </div>
      </div>
      <ControlSettings game="emerald" {...input} />
      <form
        onSubmit={(event) => {
          event.preventDefault();
          if (enabled && command.trim()) {
            send(command.trim());
            setCommand("");
          }
        }}
      >
        <label htmlFor="chord">Send a chord</label>
        <div className="form-row">
          <input
            id="chord"
            value={command}
            onChange={(event) => {
              setCommand(event.target.value);
            }}
            placeholder="3a up"
            maxLength={1000}
            disabled={!enabled}
          />
          <button
            type="submit"
            disabled={!enabled || command.trim().length === 0}
          >
            Send
          </button>
        </div>
      </form>
    </div>
  );
}

function useInputSetup(game: GameId) {
  const profile = useInputProfile(game);
  const [open, setOpen] = useState(false);
  const [index, selectIndex] = useState<number>();
  return { profile, open, setOpen, index, selectIndex };
}
