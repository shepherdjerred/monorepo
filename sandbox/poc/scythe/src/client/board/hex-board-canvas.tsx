import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import { useQuery } from "@tanstack/react-query";
import { Application, Container, type Texture } from "pixi.js";
import { Viewport } from "pixi-viewport";
import { useBoardCameraMemory } from "#client/board/camera-memory.ts";
import { useAssets } from "#client/app/asset-context.tsx";
import { useUiSelector } from "#client/app/ui-store.ts";
import {
  BOARD_WORLD_BOUNDS,
  type BoardRenderInput,
  type BoardSceneLayers,
  type UnitHitTarget,
  createBoardSceneLayers,
  findHexAtWorldPoint,
  findUnitHitAtWorldPoint,
  loadBoardTextures,
  renderBoardScene,
} from "#client/board/board-renderer.ts";
import { useCanvasInspection } from "#client/board/canvas-inspection.ts";
import { frameClearance } from "#client/board/frame-clearance.ts";
import { useBoardPrint } from "#client/board/use-board-print.ts";
import { handleBoardSelection } from "#client/board/board-decisions.ts";
import { draftFootprint } from "#client/board/board-footprint.ts";
import {
  TerritoryOverlay,
  pixelFrame,
  positionMarker,
  type TerritoryMarkers,
} from "#client/board/territory-overlay.tsx";
import {
  factionHexes,
  useBoardInteraction,
} from "#client/app/board-interaction.ts";
import {
  BOARD_HEXES,
  getHexPixelCenter,
  HEX_RADIUS,
} from "#engine/data/board.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

export type HexBoardCanvasProps = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly canAct?: boolean;
  readonly isMutating?: boolean;
};

const cameraPoses = new Map<string, { x: number; y: number; zoom: number }>();
const EMPTY_TEXTURES: ReadonlyMap<string, Texture> = new Map();

function fitViewportToBoard(
  viewport: Viewport,
  width: number,
  height: number,
): void {
  const safeW = Math.max(width, 320);
  const safeH = Math.max(height, 240);
  viewport.resize(
    safeW,
    safeH,
    BOARD_WORLD_BOUNDS.width,
    BOARD_WORLD_BOUNDS.height,
  );
  const scaleX = safeW / BOARD_WORLD_BOUNDS.width;
  const scaleY = safeH / BOARD_WORLD_BOUNDS.height;
  const zoom = Math.max(0.35, Math.min(scaleX, scaleY, 1.35) * 0.94);
  viewport.setZoom(zoom, true);
  viewport.moveCenter(BOARD_WORLD_BOUNDS.centerX, BOARD_WORLD_BOUNDS.centerY);
}

function handleBoardClick(
  worldX: number,
  worldY: number,
  input: BoardRenderInput,
  hitTargets: readonly UnitHitTarget[],
): void {
  const hexId = findHexAtWorldPoint(worldX, worldY, draftFootprint(input));
  if (hexId === null) return;
  const unit = findUnitHitAtWorldPoint(hitTargets, worldX, worldY);
  handleBoardSelection(input, hexId, unit?.unitId);
}

export function HexBoardCanvas({
  state,
  activeSeat,
  canAct = true,
  isMutating = false,
}: HexBoardCanvasProps): ReactElement {
  const { mode, manifest, getAssetUrl } = useAssets();
  const print = useBoardPrint();
  const selectedHexId = useUiSelector((s) => s.context.selectedHexId);
  const selectedUnitId = useUiSelector((s) => s.context.selectedUnitId);
  const pendingMoveSteps = useUiSelector((s) => s.context.pendingMoveSteps);
  const pendingCarriedWorkerIds = useUiSelector(
    (s) => s.context.pendingCarriedWorkerIds,
  );
  const pendingCarriedResourceIds = useUiSelector(
    (s) => s.context.pendingCarriedResourceIds,
  );

  const memory = useBoardCameraMemory(state, cameraPoses);
  const interaction = useBoardInteraction();
  const picker = canAct && !isMutating ? interaction.picker : null;
  const moving = canAct && !isMutating && interaction.moving;
  const markers = useRef<TerritoryMarkers>(new Map());
  const frame = useCallback(
    (ids: readonly string[]) => {
      memory.sync();
      const vp = viewportRef.current;
      const host = hostNodeRef.current;
      if (!vp || !host || ids.length === 0) return;
      const box = pixelFrame(ids);
      vp.setZoom(
        Math.min(
          2,
          Math.max(
            0.35,
            Math.min(
              host.clientWidth / box.width,
              host.clientHeight / box.height,
            ),
          ),
        ),
        true,
      );
      vp.moveCenter(box.x - frameClearance(host) / vp.scale.x, box.y);
    },
    [memory],
  );
  const texturesQuery = useQuery({
    queryKey: ["scythe", "board-textures", mode, manifest],
    queryFn: () => loadBoardTextures(mode, getAssetUrl),
    staleTime: Infinity,
  });
  const textures = texturesQuery.data ?? EMPTY_TEXTURES;

  const hostNodeRef = useRef<HTMLDivElement | null>(null);
  const viewportRef = useRef<Viewport | null>(null);
  const layersRef = useRef<BoardSceneLayers | null>(null);
  const hitTargetsRef = useRef<readonly UnitHitTarget[]>([]);
  const [renderError, setRenderError] = useState<string | null>(null);

  const renderInput = useMemo<BoardRenderInput>(
    () => ({
      state,
      activeSeat,
      selectedHexId,
      selectedUnitId,
      pendingMoveSteps,
      pendingCarriedWorkerIds,
      pendingCarriedResourceIds,
      picker,
      moving,
      mode,
      print,
      textures,
    }),
    [
      state,
      activeSeat,
      selectedHexId,
      selectedUnitId,
      pendingMoveSteps,
      pendingCarriedWorkerIds,
      pendingCarriedResourceIds,
      picker,
      moving,
      mode,
      print,
      textures,
    ],
  );
  const inspect = useCanvasInspection(renderInput, markers.current);
  const renderInputRef = useRef<BoardRenderInput>(renderInput);
  renderInputRef.current = renderInput;

  const mountPixiCanvas = useCallback(
    (container: HTMLDivElement | null) => {
      hostNodeRef.current = container;
      if (container === null) return;

      let disposed = false;
      let initialized = false;
      const app = new Application();
      let viewport: Viewport | null = null;
      let observer: ResizeObserver | null = null;
      let unbindInspect: (() => void) | undefined;

      const initPixi = async (): Promise<void> => {
        try {
          const width = Math.max(container.clientWidth, 480);
          const height = Math.max(container.clientHeight, 360);
          await app.init({
            width,
            height,
            backgroundColor: "#161411",
            antialias: true,
            preference: ["webgl", "canvas"],
            resolution: Math.min(window.devicePixelRatio || 1, 2),
            autoDensity: true,
          });
          if (disposed) {
            app.destroy(true, { children: true });
            return;
          }
          initialized = true;
          container.replaceChildren(app.canvas);
          app.canvas.style.display = "block";
          app.canvas.style.width = "100%";
          app.canvas.style.height = "100%";

          const vp = new Viewport({
            screenWidth: width,
            screenHeight: height,
            worldWidth: BOARD_WORLD_BOUNDS.width,
            worldHeight: BOARD_WORLD_BOUNDS.height,
            events: app.renderer.events,
          });
          vp.drag()
            .pinch()
            .wheel()
            .decelerate()
            .clamp({ direction: "all" })
            .clampZoom({ minScale: 0.35, maxScale: 2.4 });
          app.stage.addChild(vp);

          const root = new Container();
          vp.addChild(root);
          const layers = createBoardSceneLayers(root);
          viewport = vp;
          viewportRef.current = vp;
          layersRef.current = layers;

          memory.attach({
            read: () => ({ x: vp.center.x, y: vp.center.y, zoom: vp.scale.x }),
            restore: (pose) => {
              vp.setZoom(pose.zoom, true);
              vp.moveCenter(pose.x, pose.y);
            },
            initial: () => {
              fitViewportToBoard(vp, width, height);
              const current = renderInputRef.current.state;
              if (current.viewerSeat !== null && current.phase === "playing")
                frame(factionHexes(current, current.viewerSeat));
            },
          });
          const centers = BOARD_HEXES.map((h) => ({
            id: h.id,
            center: getHexPixelCenter(h.id),
          }));
          app.ticker.add(() => {
            for (const { id, center } of centers) {
              const p = vp.toScreen(center.x, center.y);
              positionMarker(
                markers.current,
                id,
                {
                  x: p.x,
                  y: p.y,
                  visible:
                    p.x >= -50 &&
                    p.y >= -50 &&
                    p.x <= vp.screenWidth + 50 &&
                    p.y <= vp.screenHeight + 50,
                },
                HEX_RADIUS * vp.scale.x,
              );
            }
          });
          hitTargetsRef.current = renderBoardScene(
            layers,
            renderInputRef.current,
          );

          unbindInspect = inspect.bind(app.canvas, (ev) => {
            const box = app.canvas.getBoundingClientRect();
            const pos = vp.toWorld(ev.clientX - box.left, ev.clientY - box.top);
            return findHexAtWorldPoint(
              pos.x,
              pos.y,
              draftFootprint(renderInputRef.current),
            );
          });
          vp.on("clicked", (ev) => {
            if (inspect.suppressPick()) return;
            const input = renderInputRef.current;
            if (!input.moving && !input.picker) return;
            handleBoardClick(
              ev.world.x,
              ev.world.y,
              renderInputRef.current,
              hitTargetsRef.current,
            );
          });

          observer = new ResizeObserver((entries) => {
            const entry = entries[0];
            if (entry === undefined || disposed) return;
            const nextW = Math.max(Math.floor(entry.contentRect.width), 320);
            const nextH = Math.max(Math.floor(entry.contentRect.height), 240);
            const center = vp.center;
            app.renderer.resize(nextW, nextH);
            vp.resize(
              nextW,
              nextH,
              BOARD_WORLD_BOUNDS.width,
              BOARD_WORLD_BOUNDS.height,
            );
            vp.moveCenter(center);
          });
          observer.observe(container);
        } catch (error: unknown) {
          if (!disposed) {
            setRenderError(
              error instanceof Error
                ? error.message
                : "Failed to initialize board canvas",
            );
          }
        }
      };

      void initPixi();

      return () => {
        disposed = true;
        unbindInspect?.();
        memory.detach();
        observer?.disconnect();
        viewportRef.current = null;
        layersRef.current = null;
        hitTargetsRef.current = [];
        if (viewport !== null) {
          viewport.destroy({ children: true });
        }
        if (initialized) {
          app.destroy(true, { children: true });
        }
      };
    },
    [frame, memory, inspect],
  );

  useLayoutEffect(() => {
    const layers = layersRef.current;
    if (layers === null) return;
    hitTargetsRef.current = renderBoardScene(layers, renderInput);
  }, [renderInput]);

  const handleFitBoard = useCallback(() => {
    const vp = viewportRef.current;
    const host = hostNodeRef.current;
    if (vp === null || host === null) return;
    fitViewportToBoard(vp, host.clientWidth, host.clientHeight);
  }, []);

  const handleZoom = useCallback((factor: number) => {
    const vp = viewportRef.current;
    if (vp === null) return;
    const nextScale = Math.max(0.35, Math.min(2.4, vp.scale.x * factor));
    vp.setZoom(nextScale, true);
  }, []);

  return (
    <div
      data-testid="scythe-board-canvas"
      role="region"
      aria-label="Scythe Europa game board"
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: "420px",
        backgroundColor: "#161411",
        overflow: "hidden",
      }}
    >
      <div
        ref={mountPixiCanvas}
        style={{ width: "100%", height: "100%", minHeight: "420px" }}
      />
      <TerritoryOverlay
        input={renderInput}
        selectedHexId={selectedHexId}
        markers={markers.current}
        frame={frame}
      />
      {renderError === null ? null : (
        <div
          role="status"
          style={{
            position: "absolute",
            inset: 16,
            display: "flex",
            alignItems: "center",
            justifyContent: "center",
            color: "#e7e5e4",
            background: "rgba(22, 20, 17, 0.85)",
          }}
        >
          Board canvas unavailable: {renderError}
        </div>
      )}
      <div
        role="group"
        aria-label="Camera controls"
        data-board-camera-controls=""
        style={{
          position: "absolute",
          top: 12,
          right: 12,
          display: "flex",
          alignItems: "center",
          gap: 6,
          zIndex: 10,
        }}
      >
        <span
          style={{
            padding: "4px 8px",
            borderRadius: 6,
            fontSize: 11,
            fontWeight: 600,
            backgroundColor: "rgba(24, 24, 27, 0.85)",
            color: "#d6d3d1",
            border: "1px solid rgba(255,255,255,0.12)",
          }}
        >
          {mode === "steam" ? "Steam Art" : "Procedural"}
        </span>
        <button
          type="button"
          onClick={handleFitBoard}
          aria-label="Fit Board"
          style={{
            padding: "4px 10px",
            borderRadius: 6,
            fontSize: 12,
            fontWeight: 600,
            cursor: "pointer",
            backgroundColor: "rgba(28, 25, 23, 0.9)",
            color: "#fef3c7",
            border: "1px solid rgba(251, 191, 36, 0.35)",
          }}
        >
          Fit Board
        </button>
        <button
          type="button"
          onClick={() => {
            handleZoom(1.2);
          }}
          aria-label="Zoom in"
          style={{
            width: 28,
            height: 28,
            borderRadius: 6,
            fontSize: 15,
            fontWeight: 700,
            cursor: "pointer",
            backgroundColor: "rgba(28, 25, 23, 0.9)",
            color: "#fef3c7",
            border: "1px solid rgba(255,255,255,0.18)",
          }}
        >
          +
        </button>
        <button
          type="button"
          onClick={() => {
            handleZoom(0.82);
          }}
          aria-label="Zoom out"
          style={{
            width: 28,
            height: 28,
            borderRadius: 6,
            fontSize: 15,
            fontWeight: 700,
            cursor: "pointer",
            backgroundColor: "rgba(28, 25, 23, 0.9)",
            color: "#fef3c7",
            border: "1px solid rgba(255,255,255,0.18)",
          }}
        >
          -
        </button>
      </div>
    </div>
  );
}
