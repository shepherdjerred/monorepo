/**
 * Lane overflow drawer Sheet for inspecting all tiles in a (submodule, lane).
 */
import { SearchField, Sheet, State } from "@shepherdjerred/console-ui";
import { useState } from "react";
import type {
  AttackSurfaceSubmodule,
  AttackSurfaceTile,
  SecurityLane,
} from "#shared/contract.ts";
import { laneLabel, TILE_TONE_LABEL } from "#client/format.ts";

export type LaneDrawerTarget = {
  readonly submodule: AttackSurfaceSubmodule;
  readonly lane: SecurityLane;
  readonly tiles: readonly AttackSurfaceTile[];
};

export function LaneDrawerSheet({
  target,
  onClose,
  onSelectPoint,
}: {
  readonly target: LaneDrawerTarget | null;
  readonly onClose: () => void;
  readonly onSelectPoint: (id: string) => void;
}): React.JSX.Element {
  const [filter, setFilter] = useState("");
  const needle = filter.trim().toLowerCase();
  const matching =
    target === null
      ? []
      : target.tiles.filter(
          (tile) =>
            needle === "" ||
            tile.title.toLowerCase().includes(needle) ||
            tile.filePath.toLowerCase().includes(needle) ||
            (tile.symbol?.toLowerCase().includes(needle) ?? false),
        );

  return (
    <Sheet
      open={target !== null}
      onOpenChange={(open) => {
        if (!open) {
          setFilter("");
          onClose();
        }
      }}
      side="right"
      size="md"
      title={
        target === null
          ? "Lane points"
          : `${target.submodule.name} · ${laneLabel(target.lane)}`
      }
      {...(target === null
        ? {}
        : {
            description: `${String(target.tiles.length)} points in this lane`,
          })}
    >
      <div className="sec-stack">
        <SearchField
          label="Filter lane points"
          placeholder="Filter by title or file path…"
          value={filter}
          onChange={(event) => {
            setFilter(event.currentTarget.value);
          }}
        />
        {matching.length === 0 ? (
          <State kind="empty">No points match your filter.</State>
        ) : (
          <ul className="sec-list">
            {matching.map((tile) => (
              <li key={tile.id} className="sec-list-item">
                <div className="sec-list-main">
                  <button
                    type="button"
                    className="ui-btn"
                    onClick={() => {
                      onClose();
                      onSelectPoint(tile.id);
                    }}
                  >
                    <span
                      className="sec-swatch"
                      data-tone={tile.tileTone}
                      aria-hidden="true"
                    />
                    {tile.title}
                  </button>
                  <span className="ui-mono ui-muted">{tile.filePath}</span>
                </div>
                <span className="ui-muted">
                  {TILE_TONE_LABEL[tile.tileTone]}
                </span>
              </li>
            ))}
          </ul>
        )}
      </div>
    </Sheet>
  );
}
