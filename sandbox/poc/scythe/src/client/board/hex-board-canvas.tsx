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
import { useAssets } from "#client/app/asset-context.tsx";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import {
  BOARD_WORLD_BOUNDS,
  type BoardRenderInput,
  type BoardSceneLayers,
  type UnitHitTarget,
  computeMoveContext,
  createBoardSceneLayers,
  findHexAtWorldPoint,
  findUnitHitAtWorldPoint,
  loadBoardTextures,
  renderBoardScene,
  toBoardStateForMovement,
} from "#client/board/board-renderer.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";

export type HexBoardCanvasProps = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
};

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

function tryStageMoveClick(hexId: string, input: BoardRenderInput): boolean {
  if (input.selectedUnitId === null) return false;
  const moveCtx = computeMoveContext(input.state, input.activeSeat);
  const alreadyStaged = input.pendingMoveSteps.some(
    (s) => s.unitId === input.selectedUnitId,
  );
  const canStage =
    moveCtx.isMoveMode &&
    (alreadyStaged || input.pendingMoveSteps.length < moveCtx.maxUnits);
  if (!canStage) return false;

  const boardState = toBoardStateForMovement(input.state);
  const hasCargo =
    input.pendingCarriedWorkerIds.length > 0 ||
    input.pendingCarriedResourceIds.length > 0;
  const reachable = computeReachableHexes(
    boardState,
    input.activeSeat,
    input.selectedUnitId,
    { isFactoryMove: moveCtx.isFactoryMove, hasCarryCargo: hasCargo },
  );
  if (!reachable.has(hexId)) return false;

  uiStore.send({
    type: "addMoveStep",
    step: {
      unitId: input.selectedUnitId,
      toHexId: hexId,
      carriedWorkerIds: input.pendingCarriedWorkerIds,
      carriedResourceIds: input.pendingCarriedResourceIds,
    },
  });
  return true;
}

function handleBoardClick(
  worldX: number,
  worldY: number,
  input: BoardRenderInput,
  hitTargets: readonly UnitHitTarget[],
): void {
  const hexId = findHexAtWorldPoint(worldX, worldY);
  if (hexId === null) return;
  if (tryStageMoveClick(hexId, input)) return;

  uiStore.send({ type: "selectHex", hexId });
  const unitHit = findUnitHitAtWorldPoint(hitTargets, worldX, worldY);
  if (unitHit !== null && unitHit.ownerSeat === input.activeSeat) {
    uiStore.send({ type: "selectUnit", unitId: unitHit.unitId });
  }
}

export function HexBoardCanvas({
  state,
  activeSeat,
}: HexBoardCanvasProps): ReactElement {
  const { mode, manifest, getAssetUrl } = useAssets();
  const selectedHexId = useUiSelector((s) => s.context.selectedHexId);
  const selectedUnitId = useUiSelector((s) => s.context.selectedUnitId);
  const pendingMoveSteps = useUiSelector((s) => s.context.pendingMoveSteps);
  const pendingCarriedWorkerIds = useUiSelector(
    (s) => s.context.pendingCarriedWorkerIds,
  );
  const pendingCarriedResourceIds = useUiSelector(
    (s) => s.context.pendingCarriedResourceIds,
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
      mode,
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
      mode,
      textures,
    ],
  );
  const renderInputRef = useRef<BoardRenderInput>(renderInput);
  renderInputRef.current = renderInput;

  const mountPixiCanvas = useCallback((container: HTMLDivElement | null) => {
    hostNodeRef.current = container;
    if (container === null) return;

    let disposed = false;
    let initialized = false;
    const app = new Application();
    let viewport: Viewport | null = null;
    let observer: ResizeObserver | null = null;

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

        fitViewportToBoard(vp, width, height);
        hitTargetsRef.current = renderBoardScene(
          layers,
          renderInputRef.current,
        );

        vp.on("clicked", (ev) => {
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
          app.renderer.resize(nextW, nextH);
          vp.resize(
            nextW,
            nextH,
            BOARD_WORLD_BOUNDS.width,
            BOARD_WORLD_BOUNDS.height,
          );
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
  }, []);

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
