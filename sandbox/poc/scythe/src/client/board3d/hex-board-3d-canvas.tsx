import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import * as THREE from "three";
import { useAssets } from "#client/app/asset-context.tsx";
import {
  type CameraMode,
  uiStore,
  useUiSelector,
} from "#client/app/ui-store.ts";
import {
  computeMoveContext,
  toBoardStateForMovement,
} from "#client/board/board-renderer.ts";
import {
  type BoardCameraController,
  type CameraPreset,
  createBoardCameraController,
} from "#client/board3d/board-3d-camera.ts";
import {
  MoveDraftOverlayBar,
  sanitizeCarryIdsForUnit,
} from "#client/board3d/board-3d-move-cargo.tsx";
import {
  type Board3DSceneController,
  type Board3DSyncInput,
  type PickHitResult,
  computeBoardPickEligibleHexes,
  createBoard3DScene,
} from "#client/board3d/board-3d-scene.ts";
import {
  Board3DTacticalPins,
  HoverHexCard,
} from "#client/board3d/board-3d-tactical-pins.tsx";
import { getUnitsOnHex } from "#engine/rules/control.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { HexId, UnitEntity } from "#engine/types/state.ts";

export type HexBoard3DCanvasProps = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly isMoveModeActive: boolean;
  readonly canAct: boolean;
  readonly onExecuteMove: (steps: readonly MoveStepInput[]) => void;
  readonly onUndo?: ((mode: "step" | "turn") => void) | undefined;
  readonly onPlaySfx: (sfxKey: string) => void;
  readonly isMutating: boolean;
};

type InteractionSnapshot = Board3DSyncInput & {
  readonly canAct: boolean;
  readonly boardPickMaxCount: number;
  readonly onPlaySfx: (sfxKey: string) => void;
};

const BTN_STYLE = {
  padding: "5px 10px",
  borderRadius: 6,
  fontSize: 12,
  fontWeight: 600,
  cursor: "pointer",
  backgroundColor: "rgba(24, 21, 17, 0.88)",
  color: "#f2eadc",
  border: "1px solid rgba(154, 123, 62, 0.45)",
} as const;

function getUnitSfxKey(kind: UnitEntity["kind"]): string {
  if (kind === "character") return "sfx_click_character";
  return kind === "mech" ? "sfx_click_mech" : "sfx_click_worker";
}

function tryStageMoveClick(
  hit: PickHitResult,
  snap: InteractionSnapshot,
): boolean {
  if (!snap.isMoveModeActive || !snap.canAct || snap.selectedUnitId === null)
    return false;
  const moveCtx = computeMoveContext(snap.state, snap.activeSeat);
  const alreadyStaged = snap.pendingMoveSteps.some(
    (s) => s.unitId === snap.selectedUnitId,
  );
  if (
    !moveCtx.isMoveMode ||
    (!alreadyStaged && snap.pendingMoveSteps.length >= moveCtx.maxUnits)
  )
    return false;
  const boardState = toBoardStateForMovement(snap.state);
  const sanitized = sanitizeCarryIdsForUnit({
    state: snap.state,
    activeSeat: snap.activeSeat,
    unitId: snap.selectedUnitId,
    pendingMoveSteps: snap.pendingMoveSteps,
    workerIds: snap.pendingCarriedWorkerIds,
    resourceIds: snap.pendingCarriedResourceIds,
  });
  const hasCarryCargo =
    sanitized.workerIds.length > 0 || sanitized.resourceIds.length > 0;
  const reachable = computeReachableHexes(
    boardState,
    snap.activeSeat,
    snap.selectedUnitId,
    { isFactoryMove: moveCtx.isFactoryMove, hasCarryCargo },
  );
  if (!reachable.has(hit.hexId)) return false;
  uiStore.send({
    type: "addMoveStep",
    step: {
      unitId: snap.selectedUnitId,
      toHexId: hit.hexId,
      carriedWorkerIds: sanitized.workerIds,
      carriedResourceIds: sanitized.resourceIds,
    },
  });
  snap.onPlaySfx("sfx_click_button");
  return true;
}

function selectFriendlyUnitOnHex(
  hexId: HexId,
  snap: InteractionSnapshot,
): boolean {
  const friendly = getUnitsOnHex(
    toBoardStateForMovement(snap.state),
    hexId,
  ).filter((u) => u.ownerSeat === snap.activeSeat);
  if (friendly.length === 0) return false;
  const curIdx = friendly.findIndex((u) => u.id === snap.selectedUnitId);
  const picked = friendly[(curIdx + 1) % friendly.length];
  if (picked === undefined) return false;
  uiStore.send({ type: "selectUnit", unitId: picked.id });
  snap.onPlaySfx(getUnitSfxKey(picked.kind));
  return true;
}

function handleBoard3DPick(
  hit: PickHitResult | null,
  snap: InteractionSnapshot,
): void {
  if (hit === null) return;
  uiStore.send({ type: "selectHex", hexId: hit.hexId });
  if (snap.boardPickMode !== null) {
    const eligible = computeBoardPickEligibleHexes({
      boardState: toBoardStateForMovement(snap.state),
      activeSeat: snap.activeSeat,
      mode: snap.boardPickMode,
    });
    if (eligible.has(hit.hexId))
      uiStore.trigger.toggleBoardPickedHex({
        hexId: hit.hexId,
        maxCount: snap.boardPickMaxCount,
      });
    snap.onPlaySfx("sfx_click_button");
    return;
  }
  if (tryStageMoveClick(hit, snap)) return;
  if (hit.kind === "unit" && hit.ownerSeat === snap.activeSeat && snap.canAct) {
    const nextUnitId = snap.selectedUnitId === hit.unitId ? null : hit.unitId;
    uiStore.send({ type: "selectUnit", unitId: nextUnitId });
    const unit = snap.state.units[hit.unitId];
    snap.onPlaySfx(
      unit === undefined ? "sfx_click_button" : getUnitSfxKey(unit.kind),
    );
    return;
  }
  if (
    snap.isMoveModeActive &&
    snap.canAct &&
    selectFriendlyUnitOnHex(hit.hexId, snap)
  )
    return;
  if (snap.selectedUnitId !== null)
    uiStore.send({ type: "selectUnit", unitId: null });
  snap.onPlaySfx("sfx_click_button");
}

function projectPinsToDom(params: {
  readonly sceneCtrl: Board3DSceneController;
  readonly camera: THREE.Camera;
  readonly width: number;
  readonly height: number;
  readonly pinElements: Map<HexId, HTMLDivElement>;
}): void {
  if (params.width <= 0 || params.height <= 0 || params.pinElements.size === 0)
    return;
  const markers = params.sceneCtrl.getProjectedHexMarkers({
    camera: params.camera,
    width: params.width,
    height: params.height,
  });
  for (const marker of markers) {
    const el = params.pinElements.get(marker.hexId);
    if (el === undefined) continue;
    if (marker.visible) {
      el.style.display = "flex";
      el.style.transform = `translate3d(${String(Math.round(marker.screenX))}px, ${String(Math.round(marker.screenY))}px, 0) translate(-50%, -125%)`;
    } else {
      el.style.display = "none";
    }
  }
}

export function HexBoard3DCanvas({
  state,
  activeSeat,
  isMoveModeActive,
  canAct,
  onExecuteMove,
  onUndo,
  onPlaySfx,
  isMutating,
}: HexBoard3DCanvasProps): ReactElement {
  const { mode, has3dModels, getAssetUrl, getModelUrl } = useAssets();
  const selectedHexId = useUiSelector((s) => s.context.selectedHexId);
  const hoveredHexId = useUiSelector((s) => s.context.hoveredHexId);
  const selectedUnitId = useUiSelector((s) => s.context.selectedUnitId);
  const pendingMoveSteps = useUiSelector((s) => s.context.pendingMoveSteps);
  const pendingCarriedWorkerIds = useUiSelector(
    (s) => s.context.pendingCarriedWorkerIds,
  );
  const pendingCarriedResourceIds = useUiSelector(
    (s) => s.context.pendingCarriedResourceIds,
  );
  const cameraMode = useUiSelector((s) => s.context.cameraMode);
  const boardPickMode = useUiSelector((s) => s.context.boardPickMode);
  const boardPickMaxCount = useUiSelector((s) => s.context.boardPickMaxCount);
  const boardPickedHexIds = useUiSelector((s) => s.context.boardPickedHexIds);
  const showHexGrid = useUiSelector((s) => s.context.showHexGrid);
  const showTacticalPins = useUiSelector((s) => s.context.showTacticalPins);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const camCtrlRef = useRef<BoardCameraController | null>(null);
  const sceneCtrlRef = useRef<Board3DSceneController | null>(null);
  const pinElementsRef = useRef<Map<HexId, HTMLDivElement>>(new Map());
  const cleanupRef = useRef<(() => void) | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [assetVersion, setAssetVersion] = useState(0);

  const snap = useMemo<InteractionSnapshot>(
    () => ({
      state,
      activeSeat,
      selectedHexId,
      hoveredHexId,
      selectedUnitId,
      pendingMoveSteps,
      pendingCarriedWorkerIds,
      pendingCarriedResourceIds,
      isMoveModeActive,
      boardPickMode,
      boardPickMaxCount,
      boardPickedHexIds,
      showHexGrid,
      mode,
      has3dModels,
      getAssetUrl,
      getModelUrl,
      canAct,
      onPlaySfx,
    }),
    [
      state,
      activeSeat,
      selectedHexId,
      hoveredHexId,
      selectedUnitId,
      pendingMoveSteps,
      pendingCarriedWorkerIds,
      pendingCarriedResourceIds,
      isMoveModeActive,
      boardPickMode,
      boardPickMaxCount,
      boardPickedHexIds,
      showHexGrid,
      mode,
      has3dModels,
      getAssetUrl,
      getModelUrl,
      canAct,
      onPlaySfx,
    ],
  );
  const snapRef = useRef<InteractionSnapshot>(snap);
  snapRef.current = snap;
  const hoveredRef = useRef<HexId | null>(hoveredHexId);
  hoveredRef.current = hoveredHexId;

  const mountCanvas = useCallback((container: HTMLDivElement | null) => {
    cleanupRef.current?.();
    cleanupRef.current = null;
    hostRef.current = container;
    if (container === null) return;
    let disposed = false;
    let rafId = 0;
    try {
      const w = Math.max(container.clientWidth, 480);
      const h = Math.max(container.clientHeight, 360);
      const renderer = new THREE.WebGLRenderer({
        antialias: true,
        preserveDrawingBuffer: true,
      });
      renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, 2));
      renderer.setSize(w, h, false);
      renderer.toneMapping = THREE.ACESFilmicToneMapping;
      renderer.toneMappingExposure = 1.08;
      renderer.shadowMap.enabled = true;
      renderer.shadowMap.type = THREE.PCFShadowMap;
      renderer.domElement.style.cssText =
        "display:block;width:100%;height:100%;touch-action:none;";
      container.replaceChildren(renderer.domElement);

      const camera = new THREE.PerspectiveCamera(42, w / h, 0.5, 160);
      const camCtrl = createBoardCameraController({
        camera,
        domElement: renderer.domElement,
      });
      const sceneCtrl = createBoard3DScene({
        renderer,
        onAssetUpdated: () => {
          if (!disposed) setAssetVersion((v) => v + 1);
        },
      });
      camCtrl.applyPreset({
        preset: snapRef.current.boardPickMode === null ? "civ" : "fit",
        mode: uiStore.getSnapshot().context.cameraMode,
        aspect: w / h,
        immediate: true,
      });
      sceneCtrl.sync(snapRef.current);
      cameraRef.current = camera;
      camCtrlRef.current = camCtrl;
      sceneCtrlRef.current = sceneCtrl;

      let downPos: {
        readonly x: number;
        readonly y: number;
        readonly button: number;
      } | null = null;
      const computeHit = (ev: PointerEvent): PickHitResult | null => {
        const rect = renderer.domElement.getBoundingClientRect();
        return rect.width <= 0 || rect.height <= 0
          ? null
          : sceneCtrl.pickAtNdc({
              ndcX: ((ev.clientX - rect.left) / rect.width) * 2 - 1,
              ndcY: -((ev.clientY - rect.top) / rect.height) * 2 + 1,
              camera,
            });
      };
      const onDown = (ev: PointerEvent): void => {
        downPos = { x: ev.clientX, y: ev.clientY, button: ev.button };
      };
      const onMove = (ev: PointerEvent): void => {
        const hit = computeHit(ev);
        const nextHex = hit?.hexId ?? null;
        if (nextHex !== hoveredRef.current)
          uiStore.trigger.setHoveredHex({ hexId: nextHex });
        renderer.domElement.style.cursor = hit === null ? "grab" : "pointer";
      };
      const onLeave = (): void => {
        if (hoveredRef.current !== null)
          uiStore.trigger.setHoveredHex({ hexId: null });
      };
      const onUp = (ev: PointerEvent): void => {
        if (
          downPos !== null &&
          downPos.button === 0 &&
          Math.hypot(ev.clientX - downPos.x, ev.clientY - downPos.y) < 6
        ) {
          handleBoard3DPick(computeHit(ev), snapRef.current);
        }
        downPos = null;
      };
      renderer.domElement.addEventListener("pointerdown", onDown);
      renderer.domElement.addEventListener("pointermove", onMove);
      renderer.domElement.addEventListener("pointerleave", onLeave);
      renderer.domElement.addEventListener("pointerup", onUp);

      const observer = new ResizeObserver((entries) => {
        const rect = entries[0]?.contentRect;
        if (rect === undefined || disposed) return;
        const nw = Math.max(Math.floor(rect.width), 320);
        const nh = Math.max(Math.floor(rect.height), 240);
        renderer.setSize(nw, nh, false);
        camera.aspect = nw / nh;
        camera.updateProjectionMatrix();
      });
      observer.observe(container);

      const timer = new THREE.Timer();
      timer.connect(document);
      const loop = (timestamp: number): void => {
        if (disposed) return;
        timer.update(timestamp);
        const delta = Math.min(timer.getDelta(), 0.1);
        camCtrl.update(delta);
        sceneCtrl.tick(timer.getElapsed(), delta);
        renderer.render(sceneCtrl.scene, camera);
        projectPinsToDom({
          sceneCtrl,
          camera,
          width: container.clientWidth,
          height: container.clientHeight,
          pinElements: pinElementsRef.current,
        });
        rafId = requestAnimationFrame(loop);
      };
      rafId = requestAnimationFrame(loop);

      cleanupRef.current = () => {
        disposed = true;
        cancelAnimationFrame(rafId);
        observer.disconnect();
        timer.dispose();
        renderer.domElement.removeEventListener("pointerdown", onDown);
        renderer.domElement.removeEventListener("pointermove", onMove);
        renderer.domElement.removeEventListener("pointerleave", onLeave);
        renderer.domElement.removeEventListener("pointerup", onUp);
        camCtrl.dispose();
        sceneCtrl.dispose();
        renderer.dispose();
        cameraRef.current = null;
        camCtrlRef.current = null;
        sceneCtrlRef.current = null;
      };
    } catch (error: unknown) {
      setRenderError(
        error instanceof Error
          ? error.message
          : "Failed to initialize 3D board",
      );
    }
  }, []);

  useLayoutEffect(() => {
    const sceneCtrl = sceneCtrlRef.current;
    const camera = cameraRef.current;
    const host = hostRef.current;
    if (sceneCtrl === null) return;
    sceneCtrl.sync(snap);
    if (camera !== null && host !== null) {
      projectPinsToDom({
        sceneCtrl,
        camera,
        width: host.clientWidth,
        height: host.clientHeight,
        pinElements: pinElementsRef.current,
      });
    }
  }, [snap, assetVersion, showTacticalPins]);

  useLayoutEffect(() => {
    const camCtrl = camCtrlRef.current;
    const host = hostRef.current;
    if (camCtrl === null || host === null) return;
    camCtrl.setMode({
      mode: cameraMode,
      aspect:
        Math.max(host.clientWidth, 320) / Math.max(host.clientHeight, 240),
    });
  }, [cameraMode]);

  const applyCameraPreset = useCallback(
    (preset: CameraPreset, nextMode?: CameraMode) => {
      const host = hostRef.current;
      const camCtrl = camCtrlRef.current;
      if (host === null || camCtrl === null) return;
      const targetMode = nextMode ?? cameraMode;
      if (nextMode !== undefined && nextMode !== cameraMode)
        uiStore.trigger.setCameraMode({ mode: nextMode });
      camCtrl.applyPreset({
        preset,
        mode: targetMode,
        aspect:
          Math.max(host.clientWidth, 320) / Math.max(host.clientHeight, 240),
      });
      onPlaySfx("sfx_click_button");
    },
    [cameraMode, onPlaySfx],
  );

  const registerPin = useCallback((hexId: HexId, el: HTMLDivElement | null) => {
    if (el === null) pinElementsRef.current.delete(hexId);
    else pinElementsRef.current.set(hexId, el);
  }, []);

  const handleSelectHexPin = useCallback((hexId: HexId) => {
    handleBoard3DPick({ kind: "hex", hexId }, snapRef.current);
  }, []);

  const handleSelectHexUnitPin = useCallback(
    (hexId: HexId, seatIndex: number) => {
      const current = snapRef.current;
      if (
        current.boardPickMode !== null ||
        tryStageMoveClick({ kind: "hex", hexId }, current)
      ) {
        handleBoard3DPick({ kind: "hex", hexId }, current);
        return;
      }
      uiStore.send({ type: "selectHex", hexId });
      if (
        seatIndex === current.activeSeat &&
        current.canAct &&
        selectFriendlyUnitOnHex(hexId, current)
      )
        return;
      current.onPlaySfx("sfx_click_button");
    },
    [],
  );

  return (
    <div
      data-testid="scythe-board-canvas"
      data-board-mode="3d"
      role="region"
      aria-label="Scythe Europa 3D game board"
      style={{
        position: "relative",
        width: "100%",
        height: "100%",
        minHeight: "420px",
        backgroundColor: "#14120f",
        overflow: "hidden",
      }}
    >
      <div
        ref={mountCanvas}
        style={{ width: "100%", height: "100%", minHeight: "420px" }}
      />
      {showTacticalPins ? (
        <Board3DTacticalPins
          state={state}
          activeSeat={activeSeat}
          selectedHexId={selectedHexId}
          selectedUnitId={selectedUnitId}
          getAssetUrl={getAssetUrl}
          onRegisterPin={registerPin}
          onSelectHex={handleSelectHexPin}
          onSelectHexUnit={handleSelectHexUnitPin}
        />
      ) : null}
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
            background: "rgba(20, 17, 14, 0.88)",
          }}
        >
          3D Board unavailable: {renderError}
        </div>
      )}
      {hoveredHexId === null ? null : (
        <HoverHexCard
          state={state}
          hoveredHexId={hoveredHexId}
          getAssetUrl={getAssetUrl}
        />
      )}
      {isMoveModeActive ? (
        <MoveDraftOverlayBar
          state={state}
          activeSeat={activeSeat}
          canAct={canAct}
          isMutating={isMutating}
          selectedHexId={selectedHexId}
          selectedUnitId={selectedUnitId}
          pendingMoveSteps={pendingMoveSteps}
          pendingCarriedWorkerIds={pendingCarriedWorkerIds}
          pendingCarriedResourceIds={pendingCarriedResourceIds}
          onExecuteMove={onExecuteMove}
          onUndo={onUndo}
          onPlaySfx={onPlaySfx}
        />
      ) : null}
      <div className="board-3d-camera-hud" aria-label="Camera Controls">
        <button
          type="button"
          onClick={() => {
            uiStore.trigger.toggleTacticalPins();
            onPlaySfx("sfx_click_button");
          }}
          style={{
            ...BTN_STYLE,
            borderColor: showTacticalPins
              ? "#f4c45c"
              : "rgba(154, 123, 62, 0.45)",
            color: showTacticalPins ? "#fde68a" : "#a8a29e",
          }}
        >
          Pins
        </button>
        <button
          type="button"
          onClick={() => {
            uiStore.trigger.toggleHexGrid();
            onPlaySfx("sfx_click_button");
          }}
          style={{
            ...BTN_STYLE,
            borderColor: showHexGrid ? "#f4c45c" : "rgba(154, 123, 62, 0.45)",
            color: showHexGrid ? "#fde68a" : "#a8a29e",
          }}
        >
          Grid
        </button>
        <button
          type="button"
          onClick={() => {
            applyCameraPreset(
              cameraMode === "3d" ? "top" : "civ",
              cameraMode === "3d" ? "2d" : "3d",
            );
          }}
          style={BTN_STYLE}
        >
          {cameraMode === "3d" ? "3D" : "2D"}
        </button>
        <button
          type="button"
          onClick={() => {
            applyCameraPreset("civ", "3d");
          }}
          style={BTN_STYLE}
        >
          Civ Tilt
        </button>
        <button
          type="button"
          onClick={() => {
            applyCameraPreset("top");
          }}
          style={BTN_STYLE}
        >
          Top-Down
        </button>
        <button
          type="button"
          onClick={() => {
            applyCameraPreset("fit");
          }}
          style={BTN_STYLE}
        >
          Fit
        </button>
        <button
          type="button"
          aria-label="Zoom in"
          onClick={() => {
            camCtrlRef.current?.zoomBy(0.8);
          }}
          style={BTN_STYLE}
        >
          +
        </button>
        <button
          type="button"
          aria-label="Zoom out"
          onClick={() => {
            camCtrlRef.current?.zoomBy(1.25);
          }}
          style={BTN_STYLE}
        >
          -
        </button>
      </div>
    </div>
  );
}
