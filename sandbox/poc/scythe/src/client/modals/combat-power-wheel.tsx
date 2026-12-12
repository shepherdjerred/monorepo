import type { ReactElement } from "react";
import { useAssets } from "#client/app/asset-context.tsx";

const WHEEL_NOTCHES = [0, 1, 2, 3, 4, 5, 6, 7] as const;

export function CombatPowerWheel({
  baseId,
  dialValue,
  maxDial,
  availablePower,
  onSelectDial,
}: {
  readonly baseId: string;
  readonly dialValue: number;
  readonly maxDial: number;
  readonly availablePower: number;
  readonly onSelectDial: (next: number) => void;
}): ReactElement {
  const { mode, getAssetUrl } = useAssets();
  const wheelUrl = mode === "steam" ? getAssetUrl("ui/combat_wheel") : null;
  const rotationDeg = dialValue * -45;

  return (
    <div className="combat-wheel-row">
      <div className="combat-wheel-frame">
        {wheelUrl === null ? null : (
          <img
            src={wheelUrl}
            alt=""
            className="combat-wheel-disc"
            style={{ transform: `rotate(${String(rotationDeg)}deg)` }}
          />
        )}
        <div className="combat-wheel-readout">
          <span className="combat-wheel-badge">{String(dialValue)}</span>
        </div>
      </div>
      <div
        style={{
          flex: "1 1 240px",
          display: "flex",
          flexDirection: "column",
          gap: "0.5rem",
        }}
      >
        <div
          style={{
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: "0.5rem",
          }}
        >
          <label
            htmlFor={`${baseId}-dial`}
            style={{ fontWeight: 700, fontSize: "0.86rem" }}
          >
            Power Wheel: {String(dialValue)} / {String(maxDial)} (Pool:{" "}
            {String(availablePower)})
          </label>
          <div style={{ display: "inline-flex", gap: "0.3rem" }}>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Decrease power dial"
              disabled={dialValue <= 0}
              onClick={() => {
                onSelectDial(Math.max(0, dialValue - 1));
              }}
            >
              -
            </button>
            <button
              type="button"
              className="btn btn-sm"
              aria-label="Increase power dial"
              disabled={dialValue >= maxDial}
              onClick={() => {
                onSelectDial(Math.min(maxDial, dialValue + 1));
              }}
            >
              +
            </button>
          </div>
        </div>
        <input
          id={`${baseId}-dial`}
          type="range"
          min={0}
          max={maxDial}
          value={dialValue}
          onChange={(e) => {
            onSelectDial(Number(e.target.value));
          }}
        />
        <div
          className="pill-list"
          role="group"
          aria-label="Power wheel notches"
        >
          {WHEEL_NOTCHES.map((notch) => (
            <button
              key={notch}
              type="button"
              disabled={notch > maxDial}
              className={`pill-toggle ${dialValue === notch ? "is-checked" : ""}`}
              onClick={() => {
                onSelectDial(notch);
              }}
            >
              {String(notch)}
            </button>
          ))}
        </div>
      </div>
    </div>
  );
}
