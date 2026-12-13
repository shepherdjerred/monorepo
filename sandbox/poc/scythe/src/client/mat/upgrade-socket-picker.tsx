import { useState } from "react";
import {
  availableUpgradeSources,
  availableUpgradeDestinations,
  upgradeEffect,
  type UpgradePair,
  type UpgradeSource,
} from "#engine/rules/mat-upgrades.ts";
import type { ViewerPlayerState } from "#engine/types/projection.ts";
import type { GameConfig } from "#engine/types/state.ts";
import { cubeKey, costKey, useMatPiecePicker } from "./mat-pieces.tsx";

export function UpgradeSocketPicker({
  player,
  config,
  pair,
  onChange,
  enabled = true,
}: {
  player: ViewerPlayerState;
  config: GameConfig;
  pair: UpgradePair | undefined;
  onChange: (choice: UpgradePair | undefined) => void;
  enabled?: boolean;
}) {
  const [lifted, setLifted] = useState<UpgradeSource | null>(null);
  const sources = availableUpgradeSources(player, config);
  const destinations = availableUpgradeDestinations(player, config);
  const source = sources.find(
    (s) => s.sourceSocket === (pair?.sourceSocket ?? lifted?.sourceSocket),
  );
  const destination = destinations.find(
    (d) =>
      d.bottomSectionIndex === pair?.bottomSectionIndex &&
      d.destinationSocket === pair.destinationSocket,
  );
  let eligible = sources.map((s) => cubeKey(s));
  if (source) eligible = destinations.map((d) => costKey(d));
  useMatPiecePicker(
    enabled && sources.length > 0
      ? {
          face: "player",
          eligible: destination ? [] : eligible,
          ...(source ? { selected: cubeKey(source) } : {}),
          ...(destination ? { placed: costKey(destination) } : {}),
          pick: (key) => {
            if (!source) {
              setLifted(sources.find((s) => cubeKey(s) === key) ?? null);
              return;
            }
            const target = destinations.find((d) => costKey(d) === key);
            if (target) onChange({ ...source, ...target });
          },
        }
      : null,
  );
  if (sources.length === 0 || destinations.length === 0)
    return <p>All six cubes have been moved.</p>;
  return (
    <div className="socket-instruction" aria-live="polite">
      <strong>
        {source && destination
          ? upgradeEffect(player, source, destination, config)
          : source
            ? "Place your cube on a bracketed red cost."
            : "Lift a cube from a green benefit on the player mat."}
      </strong>
      {source && (
        <button
          className="turn-link"
          type="button"
          onClick={() => {
            onChange(undefined);
            setLifted(null);
          }}
        >
          Change cube
        </button>
      )}
    </div>
  );
}
