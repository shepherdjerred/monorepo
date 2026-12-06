import { isAccessibleActivation } from "#client/app/inspection-hold.ts";
import {
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type KeyboardEvent,
} from "react";
import { StagedMoves } from "#client/board/staged-moves.tsx";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import {
  factionHexes,
  subscribeBoardFocus,
} from "#client/app/board-interaction.ts";
import {
  handleBoardSelection,
  previewMoves,
  reachableForDraft,
  undoPendingMove,
  visibleBoardAtDraft,
  type BoardDecision,
} from "#client/board/board-decisions.ts";
import {
  BOARD_HEXES,
  getHexDef,
  getHexPixelCenter,
} from "#engine/data/board.ts";
import { useBoardPrintQuery } from "#client/board/use-board-print.ts";
import { placeCargoTray } from "#client/board/place-cargo.ts";
import { TileContents } from "#client/board/cargo-tray.tsx";
import { useAssets } from "#client/app/asset-context.tsx";
import { useInspection } from "#client/app/inspection.tsx";
import { inspectTerritory } from "#client/board/inspect-territory.ts";
import { neighborForKey } from "#client/board/hex-navigation.ts";
import { boardFootprint } from "#client/board/board-footprint.ts";
import type { HexDef } from "#engine/types/state.ts";
import "#client/board/territories.css";

export type TerritoryMarkers = Map<string, HTMLDivElement>;
export function positionMarker(
  markers: TerritoryMarkers,
  id: string,
  { x, y, visible }: { x: number; y: number; visible: boolean },
  radius: number,
): void {
  const marker = markers.get(id);
  if (!marker) return;
  marker.hidden = !visible;
  if (visible) {
    if (marker.dataset["tray"] === "true") placeCargoTray(marker, x, y, radius);
    marker.style.transform = `translate3d(${String(Math.round(x))}px,${String(Math.round(y))}px,0)`;
    marker.style.setProperty(
      "--tile-radius",
      `${String(Math.round(radius))}px`,
    );
  }
}

function orientationLabel(
  state: BoardDecision["state"],
  hex: HexDef,
  orientation: number | null,
) {
  if (orientation === null) return "";
  const units = Object.values(state.units).filter(
    (unit) => unit.location === hex.id,
  );
  const owned = units.filter((unit) => unit.ownerSeat === orientation);
  const home = hex.homeFaction === state.players[orientation]?.faction;
  return [
    home ? "Your home base" : "",
    owned.some((u) => u.kind === "character") ? "Your character" : "",
    owned.some((u) => u.kind === "worker") ? "Your workers" : "",
  ]
    .filter(Boolean)
    .join(" · ");
}

const introduced = new Set<string>();
export function TerritoryOverlay({
  input,
  selectedHexId,
  markers,
  frame,
}: {
  readonly input: BoardDecision;
  readonly selectedHexId: string | null;
  readonly markers: TerritoryMarkers;
  readonly frame: (ids: readonly string[]) => void;
}) {
  const { state, picker, moving } = input;
  const boardPrint = useBoardPrintQuery();
  const { getAssetUrl } = useAssets();
  const inspection = useInspection();
  const draft = moving ? previewMoves(input) : null;
  const visibleState = visibleBoardAtDraft(input, draft);
  const footprint = useMemo(
    () => boardFootprint(visibleState, reachableForDraft(input)),
    [input, visibleState],
  );
  const territories = useMemo(
    () =>
      BOARD_HEXES.filter((hex) => footprint.has(hex.id)).map((hex) => ({
        hex,
        entry: inspectTerritory(visibleState, hex.id, getAssetUrl),
      })),
    [visibleState, getAssetUrl, footprint],
  );
  const replaying = useUiSelector((s) => s.context.replaySeq !== null);
  const viewer = state.viewerSeat;
  const isPlaying = state.phase === "playing";
  const [focusId, setFocusId] = useState(
    viewer === null ? BOARD_HEXES[0]?.id : factionHexes(state, viewer)[0],
  );
  const [orientation, setOrientation] = useState<number | null>(viewer);
  const [historyHexes, setHistoryHexes] = useState<readonly string[]>([]);
  const buttons = useRef(new Map<string, HTMLButtonElement>());
  const latest = useRef({ state, frame, replaying });
  latest.current = { state, frame, replaying };
  useLayoutEffect(
    () =>
      subscribeBoardFocus((request) => {
        if ("seat" in request) {
          setOrientation(latest.current.replaying ? null : request.seat);
          setHistoryHexes([]);
          latest.current.frame(
            factionHexes(latest.current.state, request.seat),
          );
        } else {
          setOrientation(null);
          setHistoryHexes(request.hexIds);
          latest.current.frame(request.hexIds);
        }
      }),
    [],
  );
  useLayoutEffect(() => {
    if (replaying || !isPlaying || viewer === null) {
      setOrientation(null);
      return;
    }
    setHistoryHexes([]);
    const faction = latest.current.state.players[viewer]?.faction;
    const key = JSON.stringify([location.pathname, viewer, faction]);
    if (introduced.has(key)) {
      setOrientation(null);
      return;
    }
    introduced.add(key);
    setOrientation(viewer);
  }, [viewer, replaying, isPlaying]);
  useLayoutEffect(() => {
    if (orientation === null) return;
    const timer = globalThis.setTimeout(() => {
      setOrientation(null);
    }, 6000);
    return () => {
      globalThis.clearTimeout(timer);
    };
  }, [orientation, state.viewerSeat]);
  useLayoutEffect(() => {
    if (!moving || input.pendingMoveSteps.length === 0) return;
    for (const unitId of previewMoves(input).invalidSteps)
      uiStore.trigger.removeMoveStep({ unitId });
  }, [input, moving]);
  useLayoutEffect(() => {
    if (!moving || input.selectedUnitId === null) return;
    const cancel = (event: globalThis.KeyboardEvent) => {
      if (event.key !== "Escape" || event.defaultPrevented) return;
      const target = event.target;
      if (
        target !== document.body &&
        !(
          target instanceof HTMLElement &&
          target.closest("[data-testid='scythe-board-canvas']")
        )
      )
        return;
      event.preventDefault();
      uiStore.trigger.selectHex({ hexId: null });
      uiStore.trigger.selectUnit({ unitId: null });
    };
    document.addEventListener("keydown", cancel);
    return () => {
      document.removeEventListener("keydown", cancel);
    };
  }, [input.selectedUnitId, moving]);
  const key = (event: KeyboardEvent<HTMLButtonElement>, hex: HexDef) => {
    if (event.key.toLowerCase() === "i") {
      event.preventDefault();
      inspection.inspect(
        inspectTerritory(visibleState, hex.id, getAssetUrl),
        event.currentTarget,
      );
    } else if (event.key.startsWith("Arrow")) {
      event.preventDefault();
      const next = neighborForKey(hex, event.key, event.shiftKey);
      if (next !== undefined && buttons.current.has(next)) {
        setFocusId(next);
        frame([next]);
        const marker = markers.get(next);
        if (marker) marker.hidden = false;
        buttons.current.get(next)?.focus({ preventScroll: true });
      }
    } else if (event.key === "Escape") {
      event.preventDefault();
      if (picker?.onCancel) picker.onCancel();
      else {
        uiStore.trigger.selectHex({ hexId: null });
        uiStore.trigger.selectUnit({ unitId: null });
      }
    }
  };
  const accessibleFocus =
    focusId !== undefined && footprint.has(focusId)
      ? focusId
      : territories[0]?.hex.id;
  return (
    <div className="territory-overlay">
      {boardPrint.isError && (
        <span role="alert" className="board-print-error">
          {boardPrint.error.message}
        </span>
      )}
      {territories.map(({ hex, entry }) => {
        const orientationText = orientationLabel(
          visibleState,
          hex,
          orientation,
        );
        const staged = input.pendingMoveSteps.filter(
          (step) => step.toHexId === hex.id,
        );
        const badge = picker?.badges?.[hex.id];
        const showTray = selectedHexId === hex.id && moving;
        return (
          <div
            className="territory-anchor"
            data-hex-id={hex.id}
            data-tray={showTray}
            key={hex.id}
            ref={(el) => {
              if (el) markers.set(hex.id, el);
              else markers.delete(hex.id);
            }}
          >
            <button
              className="territory-kbd"
              aria-description="Use arrow keys to explore. Shift with Up or Down chooses the other diagonal. Enter selects. Press I to inspect."
              tabIndex={hex.id === accessibleFocus ? 0 : -1}
              aria-label={[
                `${hex.terrain} territory.`,
                entry.detail,
                entry.items?.map((item) => item.title).join(", "),
                picker?.eligibleHexIds.includes(hex.id) === true
                  ? picker.label
                  : "",
              ]
                .filter(Boolean)
                .join(" ")}
              ref={(el) => {
                if (el) buttons.current.set(hex.id, el);
                else buttons.current.delete(hex.id);
              }}
              onFocus={(e) => {
                setFocusId(hex.id);
                if (e.currentTarget.matches(":focus-visible"))
                  inspection.preview(entry, e.currentTarget, true);
              }}
              onBlur={(ev) => {
                inspection.leave(ev.currentTarget);
              }}
              onKeyDown={(event) => {
                key(event, hex);
              }}
              onClick={(e) => {
                if (input.moving || input.picker)
                  handleBoardSelection(input, hex.id);
                else if (isAccessibleActivation(e.nativeEvent))
                  inspection.inspect(
                    inspectTerritory(visibleState, hex.id, getAssetUrl),
                    e.currentTarget,
                  );
              }}
            />

            {historyHexes.includes(hex.id) && (
              <span className="territory-history-ring" />
            )}
            {orientationText && !picker && !moving && (
              <span className="territory-orientation">{orientationText}</span>
            )}
            {picker !== null && badge !== undefined && (
              <span className="territory-badge">
                {badge}
                {picker.onDecrease && (
                  <button
                    type="button"
                    aria-label={`Decrease allocation on ${hex.terrain}`}
                    onClick={() => picker.onDecrease?.(hex.id)}
                  >
                    −
                  </button>
                )}
              </span>
            )}
            {moving && staged.length > 0 && (
              <StagedMoves
                input={input}
                steps={staged}
                remaining={draft?.remainingSteps}
                onUndo={(id, keyboard) => {
                  const restored = undoPendingMove(state, input.activeSeat, id);
                  if (keyboard && restored !== null) {
                    frame([restored]);
                    const marker = markers.get(restored);
                    if (marker) marker.hidden = false;
                    buttons.current
                      .get(restored)
                      ?.focus({ preventScroll: true });
                  }
                }}
              />
            )}
            {showTray && (
              <TileContents
                key={input.selectedUnitId ?? hex.id}
                input={input}
                hex={hex}
              />
            )}
          </div>
        );
      })}
    </div>
  );
}

export function pixelFrame(ids: readonly string[]) {
  const centers = ids.map((id) => getHexPixelCenter(getHexDef(id).id));
  const xs = centers.map((p) => p.x),
    ys = centers.map((p) => p.y);
  const minX = Math.min(...xs),
    maxX = Math.max(...xs),
    minY = Math.min(...ys),
    maxY = Math.max(...ys);
  return {
    x: (minX + maxX) / 2,
    y: (minY + maxY) / 2,
    width: maxX - minX + 430,
    height: maxY - minY + 380,
  };
}
