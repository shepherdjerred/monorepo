import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactElement,
} from "react";
import * as THREE from "three";
import { createPortal } from "react-dom";
import {
  CameraSettings,
  observeCameraAngle,
  type CameraAngle,
} from "./camera-settings.tsx";
import { useBoardCameraMemory } from "#client/board/camera-memory.ts";
import { useAssets } from "#client/app/asset-context.tsx";
import { uiStore, useUiSelector } from "#client/app/ui-store.ts";
import {
  useBoardInteraction,
  factionHexes,
} from "#client/app/board-interaction.ts";
import { projectPinsToDom } from "#client/board3d/project-markers.ts";
import { useCanvasInspection } from "#client/board/canvas-inspection.ts";
import { useBoardPrint } from "#client/board/use-board-print.ts";
import { handleBoardSelection } from "#client/board/board-decisions.ts";
import {
  TerritoryOverlay,
  pixelFrame,
} from "#client/board/territory-overlay.tsx";
import {
  type BoardCameraController,
  type CameraPreset,
  createBoardCameraController,
} from "#client/board3d/board-3d-camera.ts";
import {
  type Board3DSceneController,
  type Board3DSyncInput,
  type PickHitResult,
  createBoard3DScene,
} from "#client/board3d/board-3d-scene.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type { HexId } from "#engine/types/state.ts";

export type HexBoard3DCanvasProps = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly canAct: boolean;
  readonly onPlaySfx: (sfxKey: string) => void;
  readonly cameraSettingsHost: HTMLElement | null;
  readonly isMutating: boolean;
};

type InteractionSnapshot = Board3DSyncInput & {
  readonly canAct: boolean;
  readonly onPlaySfx: (sfxKey: string) => void;
};

const cameraPoses = new Map<
  string,
  { position: THREE.Vector3; target: THREE.Vector3 }
>();
function handleBoard3DPick(
  hit: PickHitResult | null,
  input: InteractionSnapshot,
): void {
  if (!hit) return;
  handleBoardSelection(
    input,
    hit.hexId,
    hit.kind === "unit" ? hit.unitId : undefined,
  );
  input.onPlaySfx("sfx_click_button");
}

function BoardRenderError({ message }: { readonly message: string }) {
  return (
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
      3D Board unavailable: {message}
    </div>
  );
}

export function HexBoard3DCanvas({
  state,
  activeSeat,
  canAct,
  onPlaySfx,
  cameraSettingsHost,
  isMutating,
}: HexBoard3DCanvasProps): ReactElement {
  const { mode, getAssetUrl, manifest } = useAssets();
  const print = useBoardPrint();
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
  const memory = useBoardCameraMemory(state, cameraPoses);
  const interaction = useBoardInteraction();
  const moving = interaction.moving && canAct && !isMutating;
  const picker = canAct && !isMutating ? interaction.picker : null;
  const showHexGrid = useUiSelector((s) => s.context.showHexGrid);
  const [angle, setAngle] = useState<CameraAngle | null>(null);

  const hostRef = useRef<HTMLDivElement | null>(null);
  const cameraRef = useRef<THREE.PerspectiveCamera | null>(null);
  const camCtrlRef = useRef<BoardCameraController | null>(null);
  const sceneCtrlRef = useRef<Board3DSceneController | null>(null);
  const pinElementsRef = useRef<Map<HexId, HTMLDivElement>>(new Map());
  const cleanupRef = useRef<(() => void) | null>(null);
  const [renderError, setRenderError] = useState<string | null>(null);
  const [modelError, setModelError] = useState<string | null>(null);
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
      moving,
      picker,
      showHexGrid,
      mode,
      models: manifest.models,
      print,
      getAssetUrl,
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
      moving,
      picker,
      showHexGrid,
      mode,
      manifest.models,
      print,
      getAssetUrl,
      canAct,
      onPlaySfx,
    ],
  );
  const inspect = useCanvasInspection(snap, pinElementsRef.current);
  const snapRef = useRef<InteractionSnapshot>(snap);
  snapRef.current = snap;
  const hoveredRef = useRef<HexId | null>(hoveredHexId);
  hoveredRef.current = hoveredHexId;

  const mountCanvas = useCallback(
    (container: HTMLDivElement | null) => {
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
          onModelError: (message) => {
            if (!disposed) setModelError(message);
          },
          onAssetUpdated: () => {
            if (!disposed) setAssetVersion((v) => v + 1);
          },
        });
        camCtrl.applyPreset({
          preset: "civ",
          aspect: w / h,
          immediate: true,
        });
        memory.attach({
          read: () => ({
            position: camera.position.clone(),
            target: camCtrl.controls.target.clone(),
          }),
          restore: (pose) => {
            camera.position.copy(pose.position);
            camCtrl.controls.target.copy(pose.target);
            camCtrl.controls.update();
          },
          initial: () => {
            const initial = snapRef.current.state;
            if (initial.viewerSeat !== null && initial.phase === "playing")
              camCtrl.focusArea(
                pixelFrame(factionHexes(initial, initial.viewerSeat)),
              );
          },
        });
        sceneCtrl.sync(snapRef.current);
        const stopAngleObserver = observeCameraAngle(camCtrl, setAngle);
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
                territoryFirst:
                  snapRef.current.picker !== null ||
                  (snapRef.current.moving &&
                    snapRef.current.selectedUnitId !== null),
                ndcX: ((ev.clientX - rect.left) / rect.width) * 2 - 1,
                ndcY: -((ev.clientY - rect.top) / rect.height) * 2 + 1,
                camera,
              });
        };
        const unbindInspect = inspect.bind(
          renderer.domElement,
          (ev) => computeHit(ev)?.hexId ?? null,
        );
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
            const hit = computeHit(ev);
            const input = snapRef.current;
            if (!inspect.suppressPick() && (input.moving || input.picker))
              handleBoard3DPick(hit, input);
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
          stopAngleObserver();
          disposed = true;
          cancelAnimationFrame(rafId);
          observer.disconnect();
          timer.dispose();
          unbindInspect();
          renderer.domElement.removeEventListener("pointerdown", onDown);
          renderer.domElement.removeEventListener("pointermove", onMove);
          renderer.domElement.removeEventListener("pointerleave", onLeave);
          renderer.domElement.removeEventListener("pointerup", onUp);
          memory.detach();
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
    },
    [memory, inspect],
  );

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
  }, [snap, assetVersion]);

  const applyCameraPreset = useCallback(
    (preset: CameraPreset) => {
      const host = hostRef.current;
      const camCtrl = camCtrlRef.current;
      if (host === null || camCtrl === null) return;
      camCtrl.applyPreset({
        preset,
        aspect:
          Math.max(host.clientWidth, 320) / Math.max(host.clientHeight, 240),
      });
      onPlaySfx("sfx_click_button");
    },
    [onPlaySfx],
  );

  const frame = useCallback(
    (ids: readonly string[]) => {
      memory.sync();
      if (ids.length > 0) camCtrlRef.current?.focusArea(pixelFrame(ids));
    },
    [memory],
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
      <TerritoryOverlay
        input={snap}
        selectedHexId={selectedHexId}
        markers={pinElementsRef.current}
        frame={frame}
      />
      {modelError !== null && (
        <span role="alert" className="board-print-error">
          {modelError}
        </span>
      )}
      {renderError !== null && <BoardRenderError message={renderError} />}
      {cameraSettingsHost &&
        createPortal(
          <CameraSettings
            angle={angle}
            grid={showHexGrid}
            onPreset={applyCameraPreset}
            onGrid={() => {
              uiStore.trigger.toggleHexGrid();
              onPlaySfx("sfx_click_button");
            }}
            onZoom={(factor) => {
              camCtrlRef.current?.zoomBy(factor);
            }}
            disabled={renderError !== null}
          />,
          cameraSettingsHost,
        )}
    </div>
  );
}
