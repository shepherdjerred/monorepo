import { useEffect, useRef } from "react";
import type { LiveMapEngine } from "#src/engine/bluemap-contract.ts";

export type CoordinateHudProps = {
  readonly engine: LiveMapEngine;
  readonly onCopyCoords: (text: string) => void;
};

export function CoordinateHud({
  engine,
  onCopyCoords,
}: CoordinateHudProps): React.JSX.Element {
  const xRef = useRef<HTMLSpanElement | null>(null);
  const yRef = useRef<HTMLSpanElement | null>(null);
  const zRef = useRef<HTMLSpanElement | null>(null);

  useEffect(() => {
    return engine.onCameraFrame((pose) => {
      if (xRef.current !== null) {
        xRef.current.textContent = String(Math.round(pose.x));
      }
      if (yRef.current !== null) {
        yRef.current.textContent = String(Math.round(pose.y));
      }
      if (zRef.current !== null) {
        zRef.current.textContent = String(Math.round(pose.z));
      }
    });
  }, [engine]);

  const initial = engine.getCameraPose();

  return (
    <button
      type="button"
      className="lm-coord-pill hud-glass"
      title="Click to copy coordinates"
      aria-label="Copy current map coordinates"
      onClick={() => {
        const pose = engine.getCameraPose();
        onCopyCoords(
          `${String(Math.round(pose.x))} ${String(Math.round(pose.y))} ${String(Math.round(pose.z))}`,
        );
      }}
    >
      <span>
        <span className="lm-axis">X</span>
        <span ref={xRef}>{Math.round(initial.x)}</span>
      </span>
      <span>
        <span className="lm-axis">Y</span>
        <span ref={yRef}>{Math.round(initial.y)}</span>
      </span>
      <span>
        <span className="lm-axis">Z</span>
        <span ref={zRef}>{Math.round(initial.z)}</span>
      </span>
    </button>
  );
}
