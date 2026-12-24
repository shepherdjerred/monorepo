import { useEffect, useEffectEvent, useState } from "react";
import type { GameId } from "@arcade/common/catalog.ts";
import { normalizeControlCode } from "./keyboard.ts";
import {
  actionsForGame,
  bindingLabel,
  connectedPads,
  controllerState,
  defaultPad,
  defaultProfile,
  padKey,
  padProfile,
  readActions,
  saveProfile,
  selectPad,
  type Binding,
  type Bindings,
  type DeviceProfile,
  type InputAction,
  type InputProfile,
} from "./profiles.ts";
import "./control-settings.css";

function actionName(action: InputAction): string {
  if (action === "l" || action === "r")
    return action.toUpperCase() + " (digital)";
  if (action === "trigger-l") return "L (analog)";
  if (action === "trigger-r") return "R (analog)";
  return action
    .replace("c-stick-", "C-stick ")
    .replace("stick-", "Stick ")
    .toUpperCase();
}

type PadBaseline = {
  index: number;
  buttons: readonly number[];
  axes: readonly number[];
};
function capturePad(pad: Gamepad, baseline: PadBaseline): Binding | undefined {
  const button = pad.buttons.findIndex(
    (sample, index) =>
      (sample.pressed || sample.value >= 0.65) &&
      (baseline.buttons[index] ?? 0) < 0.35,
  );
  if (button !== -1) return { kind: "button", index: button };
  const axis = pad.axes.findIndex(
    (sample, index) => Math.abs(sample - (baseline.axes[index] ?? 0)) >= 0.55,
  );
  if (axis === -1) return undefined;
  const rest = baseline.axes[axis] ?? 0;
  return {
    kind: "axis",
    index: axis,
    rest,
    end: (pad.axes[axis] ?? 0) > rest ? 1 : -1,
  };
}

export function ControlSettings({
  game,
  profile,
  index,
  selectIndex,
  open,
  setOpen,
}: {
  game: GameId;
  profile: InputProfile;
  index: number | undefined;
  selectIndex: (index: number | undefined) => void;
  open: boolean;
  setOpen: (open: boolean) => void;
}) {
  const [devices, setDevices] = useState<Gamepad[]>([]);
  const [source, setSource] = useState<"desktop" | "pad">("desktop");
  const [capture, setCapture] = useState<InputAction>();
  const [preview, setPreview] = useState("");
  const pad = selectPad(devices, profile, index);
  const device = pad && padProfile(game, profile, pad);
  const bindings: Bindings =
    source === "desktop" ? profile.desktop : (device?.bindings ?? {});
  const update = (patch: Partial<InputProfile>) => {
    saveProfile(game, { ...profile, ...patch });
  };
  const updatePad = (patch: Partial<DeviceProfile>) => {
    if (pad && device)
      update({
        devices: { ...profile.devices, [padKey(pad)]: { ...device, ...patch } },
      });
  };
  const setBindings = (next: Bindings) => {
    if (source === "desktop") update({ desktop: next });
    else updatePad({ bindings: next });
  };
  const bind = (action: InputAction, binding: Binding) => {
    const existing = bindings[action] ?? [];
    if (!existing.some((item) => bindingLabel(item) === bindingLabel(binding)))
      setBindings({ ...bindings, [action]: [...existing.slice(-7), binding] });
    setCapture(undefined);
  };
  // An effect event, so a new `bind` each render never restarts the poll or
  // retakes the capture baseline.
  const bindCaptured = useEffectEvent(bind);

  useEffect(() => {
    if (!open) return;
    let frame = 0;
    let listed = "";
    let displayed = "";
    const initialPad = selectPad(connectedPads(), profile, index);
    const baseline = initialPad && {
      index: initialPad.index,
      buttons: initialPad.buttons.map(({ value }) => value),
      axes: [...initialPad.axes],
    };
    const poll = () => {
      const pads = connectedPads();
      const identity = JSON.stringify(
        pads.map((item) => [item.index, padKey(item)]),
      );
      if (identity !== listed) {
        listed = identity;
        setDevices(pads);
      }
      const current = selectPad(pads, profile, index);
      if (current !== undefined) {
        const settings = padProfile(game, profile, current);
        const next = describePad(game, settings, current);
        if (next !== displayed) {
          displayed = next;
          setPreview(next);
        }
        if (capture && source === "pad" && current.index === baseline?.index) {
          const binding = capturePad(current, baseline);
          if (binding) {
            bindCaptured(capture, binding);
            return;
          }
        }
      }
      frame = requestAnimationFrame(poll);
    };
    const keydown = (event: KeyboardEvent) => {
      if (!capture || event.repeat) return;
      const code = normalizeControlCode(event);
      if (code === "Escape") {
        setCapture(undefined);
        return;
      }
      if (
        source !== "desktop" ||
        code === "Tab" ||
        code === undefined ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey
      )
        return;
      event.preventDefault();
      event.stopPropagation();
      bindCaptured(capture, { kind: "key", code });
    };
    frame = requestAnimationFrame(poll);
    globalThis.addEventListener("keydown", keydown, true);
    return () => {
      cancelAnimationFrame(frame);
      globalThis.removeEventListener("keydown", keydown, true);
    };
  }, [open, game, profile, index, capture, source]);

  return (
    <details
      className="control-settings"
      data-control-settings=""
      onToggle={(event) => {
        setOpen(event.currentTarget.open);
        if (!event.currentTarget.open) setCapture(undefined);
      }}
    >
      <summary>Control settings</summary>
      <p>Gameplay input pauses while you edit bindings.</p>
      <label>
        Controller
        <select
          value={pad?.index ?? ""}
          onChange={(event) => {
            const selected = devices.find(
              (item) => String(item.index) === event.target.value,
            );
            selectIndex(selected?.index);
            update({ preferredPad: selected ? padKey(selected) : null });
            setCapture(undefined);
          }}
        >
          <option value="">
            {profile.preferredPad === null
              ? "No controller selected"
              : "Preferred controller disconnected"}
          </option>
          {devices.map((item) => (
            <option value={item.index} key={item.index}>
              {item.index + 1}. {item.id}
            </option>
          ))}
        </select>
      </label>
      <label>
        Edit bindings for
        <select
          value={source}
          onChange={(event) => {
            setSource(event.target.value === "pad" ? "pad" : "desktop");
            setCapture(undefined);
          }}
        >
          <option value="desktop">Keyboard and mouse</option>
          <option value="pad">Gamepad</option>
        </select>
      </label>
      {source === "desktop" && game !== "emerald" && (
        <label>
          Mouse drag on game video
          <select
            value={profile.mouseSteering}
            onChange={(event) => {
              const value = event.target.value;
              update({
                mouseSteering:
                  value === "main" || value === "c-stick" ? value : "off",
              });
            }}
          >
            <option value="off">Off</option>
            <option value="main">Control stick</option>
            <option value="c-stick">C-stick</option>
          </select>
        </label>
      )}
      {source === "pad" && device && (
        <div className="control-calibration">
          {game !== "emerald" && (
            <>
              <label>
                Stick deadzone ({Math.round(device.deadzone * 100)}%)
                <input
                  type="range"
                  min={0}
                  max={0.6}
                  step={0.01}
                  value={device.deadzone}
                  onChange={(event) => {
                    updatePad({ deadzone: Number(event.target.value) });
                  }}
                />
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={device.invertY}
                  onChange={(event) => {
                    updatePad({ invertY: event.target.checked });
                  }}
                />{" "}
                Invert control stick Y
              </label>
              <label>
                <input
                  type="checkbox"
                  checked={device.invertCY}
                  onChange={(event) => {
                    updatePad({ invertCY: event.target.checked });
                  }}
                />{" "}
                Invert C-stick Y
              </label>
            </>
          )}
          <output aria-live="off" className="control-preview">
            {preview}
          </output>
        </div>
      )}
      <PadConnectionHint show={source === "pad"} device={device} />
      {(source === "desktop" || device) && (
        <>
          {capture && (
            <div className="binding-capture">
              <p role="status">
                Binding {actionName(capture)}.{" "}
                {source === "pad"
                  ? "Press a button or move an axis."
                  : "Press a key or click the capture target."}
              </p>
              {source === "desktop" && (
                <div
                  className="mouse-capture-target"
                  onPointerDown={(event) => {
                    if (
                      event.pointerType === "mouse" &&
                      event.button >= 0 &&
                      event.button <= 4
                    ) {
                      event.preventDefault();
                      bind(capture, { kind: "mouse", button: event.button });
                    }
                  }}
                  onContextMenu={(event) => {
                    event.preventDefault();
                  }}
                >
                  Mouse capture target
                </div>
              )}
              <button
                type="button"
                onClick={() => {
                  setCapture(undefined);
                }}
              >
                Cancel binding
              </button>
            </div>
          )}
          <BindingList
            game={game}
            source={source}
            bindings={bindings}
            setBindings={setBindings}
            setCapture={setCapture}
          />
          <button
            type="button"
            onClick={() => {
              setCapture(undefined);
              if (source === "desktop") {
                const defaults = defaultProfile(game);
                update({
                  desktop: defaults.desktop,
                  mouseSteering: defaults.mouseSteering,
                });
              } else if (pad)
                updatePad(defaultPad(game, pad.mapping === "standard"));
            }}
          >
            Reset {source === "desktop" ? "keyboard and mouse" : "controller"}{" "}
            bindings
          </button>
        </>
      )}
    </details>
  );
}

function describePad(
  game: GameId,
  profile: DeviceProfile,
  pad: Gamepad,
): string {
  const read = readActions(profile.bindings, undefined, undefined, pad);
  const state = controllerState(read, profile, game === "mk64");
  const actions =
    game === "emerald"
      ? actionsForGame(game).filter((action) => read(action) >= 0.5)
      : state.buttons;
  const buttons =
    actions.map((action) => actionName(action)).join(", ") ||
    "No buttons pressed";
  if (game === "emerald") return buttons;
  return [
    buttons,
    `Stick ${state.stickX.toFixed(2)}, ${state.stickY.toFixed(2)}`,
    `C-stick ${state.cStickX.toFixed(2)}, ${state.cStickY.toFixed(2)}`,
    `L ${state.triggerL.toFixed(2)}, R ${state.triggerR.toFixed(2)}`,
  ].join(" · ");
}

function BindingList({
  game,
  source,
  bindings,
  setBindings,
  setCapture,
}: {
  game: GameId;
  source: "desktop" | "pad";
  bindings: Bindings;
  setBindings: (bindings: Bindings) => void;
  setCapture: (action: InputAction) => void;
}) {
  return (
    <dl className="binding-list">
      {actionsForGame(game).map((action) => (
        <div key={action}>
          <dt>{actionName(action)}</dt>
          <dd>
            {(bindings[action] ?? []).map((binding, i) => (
              <button
                type="button"
                key={bindingLabel(binding)}
                aria-label={`Remove ${bindingLabel(binding)} from ${actionName(action)}`}
                onClick={() => {
                  setBindings({
                    ...bindings,
                    [action]:
                      bindings[action]?.filter(
                        (_, bindingIndex) => bindingIndex !== i,
                      ) ?? [],
                  });
                }}
              >
                {bindingLabel(binding)} ×
              </button>
            ))}
            <button
              type="button"
              aria-label={`Add binding for ${actionName(action)}`}
              onClick={() => {
                setCapture(action);
              }}
            >
              Add
            </button>
            {source === "pad" &&
              (action === "trigger-l" || action === "trigger-r") &&
              (bindings[action] ?? []).map(
                (binding, i) =>
                  binding.kind === "axis" && (
                    <label key={bindingLabel(binding)}>
                      Full press for {bindingLabel(binding)}
                      <input
                        type="range"
                        min={
                          binding.end > binding.rest ? binding.rest + 0.11 : -1
                        }
                        max={
                          binding.end > binding.rest ? 1 : binding.rest - 0.11
                        }
                        step={0.01}
                        value={binding.end}
                        onChange={(event) => {
                          setBindings({
                            ...bindings,
                            [action]: bindings[action]?.map((otherBinding, j) =>
                              j === i
                                ? {
                                    ...binding,
                                    end: Number(event.target.value),
                                  }
                                : otherBinding,
                            ),
                          });
                        }}
                      />
                    </label>
                  ),
              )}
          </dd>
        </div>
      ))}
    </dl>
  );
}

function PadConnectionHint({
  show,
  device,
}: {
  show: boolean;
  device: DeviceProfile | undefined;
}) {
  return show && device === undefined ? (
    <p>Connect a controller and press a button to make it visible.</p>
  ) : null;
}
