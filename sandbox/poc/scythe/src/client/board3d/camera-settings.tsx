import { Maximize, Minus, Plus } from "lucide-react";
import type { CameraPreset, BoardCameraController } from "./board-3d-camera.ts";
export type CameraAngle = "civ" | "top";

export function observeCameraAngle(
  controller: BoardCameraController,
  publish: (angle: CameraAngle) => void,
) {
  let last: CameraAngle | null = null;
  const read = () => {
    const angle = controller.controls.getPolarAngle() < 0.2 ? "top" : "civ";
    if (angle !== last) {
      last = angle;
      publish(angle);
    }
  };
  read();
  controller.controls.addEventListener("change", read);
  return () => {
    controller.controls.removeEventListener("change", read);
  };
}

export function CameraSettings({
  grid,
  disabled,
  angle,
  onGrid,
  onPreset,
  onZoom,
}: {
  grid: boolean;
  disabled: boolean;
  angle: CameraAngle | null;
  onGrid: () => void;
  onPreset: (preset: CameraPreset) => void;
  onZoom: (factor: number) => void;
}) {
  return (
    <fieldset className="map-settings" disabled={disabled || angle === null}>
      <legend>Map view</legend>
      <div className="map-angle" role="group" aria-label="Camera angle">
        <button
          type="button"
          aria-pressed={angle === "civ"}
          onClick={() => {
            onPreset("civ");
          }}
        >
          Tilted
        </button>
        <button
          type="button"
          aria-pressed={angle === "top"}
          onClick={() => {
            onPreset("top");
          }}
        >
          Top-down
        </button>
      </div>
      <label className="map-grid-switch">
        Hex grid
        <input type="checkbox" role="switch" checked={grid} onChange={onGrid} />
      </label>
      <div className="map-zoom" role="group" aria-label="Map framing">
        <button
          type="button"
          onClick={() => {
            onPreset("fit");
          }}
        >
          <Maximize aria-hidden="true" size={14} />
          Fit board
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => {
            onZoom(1.25);
          }}
        >
          <Minus aria-hidden="true" size={16} />
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => {
            onZoom(0.8);
          }}
        >
          <Plus aria-hidden="true" size={16} />
        </button>
      </div>
    </fieldset>
  );
}
