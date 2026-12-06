import {
  Camera,
  Crosshair,
  Home,
  Link2,
  Maximize2,
  Minimize2,
  Minus,
  Plus,
} from "lucide-react";
import { useEffect, useRef } from "react";
import { InspectorPanel } from "#src/components/inspector-panel.tsx";
import type {
  InspectorTab,
  SharedInspectorProps,
} from "#src/components/inspector-props.ts";
import type {
  LiveMapEngine,
  MapSummary,
  ViewMode,
} from "#src/engine/bluemap-contract.ts";

export type BottomSpatialDockProps = SharedInspectorProps & {
  readonly engine: LiveMapEngine;
  readonly activeMap: MapSummary | undefined;
  readonly viewMode: ViewMode;
  readonly isFullscreen: boolean;
  readonly onToggleTab: (tab: InspectorTab) => void;
  readonly onCloseTab: () => void;
  readonly onLocateMe: () => void;
  readonly onSetViewMode: (mode: ViewMode) => void;
  readonly onResetNorth: () => void;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onResetCamera: () => void;
  readonly onScreenshot: () => void;
  readonly onCopyPermalink: () => void;
  readonly onToggleFullscreen: () => void;
};

export function BottomSpatialDock({
  engine,
  activeMap,
  viewMode,
  isFullscreen,
  onToggleTab,
  onCloseTab,
  onLocateMe,
  onSetViewMode,
  onResetNorth,
  onZoomIn,
  onZoomOut,
  onResetCamera,
  onScreenshot,
  onCopyPermalink,
  onToggleFullscreen,
  ...inspectorProps
}: BottomSpatialDockProps): React.JSX.Element {
  const compassRef = useRef<SVGSVGElement | null>(null);
  const {
    players,
    markerSets,
    followingPlayerUuid,
    detectedPlayerUuid,
    openTab,
  } = inspectorProps;

  useEffect(() => {
    return engine.onCameraFrame((pose) => {
      if (compassRef.current !== null) {
        const degrees = (-pose.rotation * 180) / Math.PI;
        compassRef.current.style.transform = `rotate(${degrees.toFixed(1)}deg)`;
      }
    });
  }, [engine]);

  const visibleLayerCount = markerSets.filter((set) => set.visible).length;
  const allowPerspective = activeMap?.perspectiveView ?? true;
  const allowFlat = activeMap?.flatView ?? true;
  const allowFree = activeMap?.freeFlightView ?? true;
  const isFollowing = followingPlayerUuid !== null;
  const showLiveDot = detectedPlayerUuid !== null && !isFollowing;

  return (
    <section className="c-bottom-wrap" aria-label="Map tools and camera">
      <InspectorPanel {...inspectorProps} onClose={onCloseTab} />

      <div className="c-dock hud-glass" role="toolbar" aria-label="Map dock">
        <button
          type="button"
          className={`c-dock-btn${openTab === "players" ? " is-active" : ""}`}
          aria-pressed={openTab === "players"}
          onClick={() => {
            onToggleTab("players");
          }}
        >
          <span>Players</span>
          <span className={`lm-badge${players.length > 0 ? " live" : ""}`}>
            {players.length}
          </span>
        </button>

        <button
          type="button"
          className={`c-dock-btn${openTab === "layers" ? " is-active" : ""}`}
          aria-pressed={openTab === "layers"}
          onClick={() => {
            onToggleTab("layers");
          }}
        >
          <span>Layers</span>
          <span className="lm-badge c-hide-mobile">{visibleLayerCount}</span>
        </button>

        <button
          type="button"
          className={`c-dock-btn${openTab === "display" ? " is-active" : ""}`}
          aria-pressed={openTab === "display"}
          onClick={() => {
            onToggleTab("display");
          }}
        >
          <span>Display</span>
        </button>

        <div className="c-dock-sep" aria-hidden="true" />

        <button
          type="button"
          className={`lm-icon-btn${isFollowing ? " is-active" : ""}`}
          aria-label={isFollowing ? "Stop following me" : "Locate Me"}
          aria-pressed={isFollowing}
          title={isFollowing ? "Stop following" : "Locate / Follow me"}
          onClick={onLocateMe}
        >
          <Crosshair size={16} aria-hidden="true" />
          <span
            className={`lm-locate-dot${showLiveDot ? " is-visible" : ""}`}
            aria-hidden="true"
          />
        </button>

        <div className="c-dock-sep" aria-hidden="true" />

        <DockViewButtons
          viewMode={viewMode}
          allowPerspective={allowPerspective}
          allowFlat={allowFlat}
          allowFree={allowFree}
          onSetViewMode={onSetViewMode}
        />

        <div className="c-dock-sep c-hide-mobile" aria-hidden="true" />

        <button
          type="button"
          className="lm-icon-btn"
          aria-label="Reset camera North"
          title="Reset North"
          onClick={onResetNorth}
        >
          <svg
            ref={compassRef}
            className="lm-compass-needle"
            width="18"
            height="18"
            viewBox="0 0 24 24"
            aria-hidden="true"
          >
            <polygon points="12,2 15.5,12 12,10.2 8.5,12" fill="#ef4444" />
            <polygon
              points="12,22 15.5,12 12,13.8 8.5,12"
              fill="currentColor"
              opacity="0.45"
            />
          </svg>
        </button>

        <DockUtilityButtons
          isFullscreen={isFullscreen}
          onZoomIn={onZoomIn}
          onZoomOut={onZoomOut}
          onResetCamera={onResetCamera}
          onScreenshot={onScreenshot}
          onCopyPermalink={onCopyPermalink}
          onToggleFullscreen={onToggleFullscreen}
        />
      </div>
    </section>
  );
}

function DockViewButtons({
  viewMode,
  allowPerspective,
  allowFlat,
  allowFree,
  onSetViewMode,
}: {
  readonly viewMode: ViewMode;
  readonly allowPerspective: boolean;
  readonly allowFlat: boolean;
  readonly allowFree: boolean;
  readonly onSetViewMode: (mode: ViewMode) => void;
}): React.JSX.Element {
  return (
    <>
      <button
        type="button"
        className={`lm-view-btn${viewMode === "perspective" ? " is-active" : ""}`}
        aria-pressed={viewMode === "perspective"}
        disabled={!allowPerspective}
        onClick={() => {
          onSetViewMode("perspective");
        }}
      >
        3D
      </button>

      <button
        type="button"
        className={`lm-view-btn${viewMode === "flat" ? " is-active" : ""}`}
        aria-pressed={viewMode === "flat"}
        disabled={!allowFlat}
        onClick={() => {
          onSetViewMode("flat");
        }}
      >
        2D
      </button>

      <button
        type="button"
        className={`lm-view-btn c-hide-mobile${viewMode === "free" ? " is-active" : ""}`}
        aria-pressed={viewMode === "free"}
        disabled={!allowFree}
        onClick={() => {
          onSetViewMode("free");
        }}
      >
        Fly
      </button>
    </>
  );
}

function DockUtilityButtons({
  isFullscreen,
  onZoomIn,
  onZoomOut,
  onResetCamera,
  onScreenshot,
  onCopyPermalink,
  onToggleFullscreen,
}: {
  readonly isFullscreen: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onResetCamera: () => void;
  readonly onScreenshot: () => void;
  readonly onCopyPermalink: () => void;
  readonly onToggleFullscreen: () => void;
}): React.JSX.Element {
  return (
    <>
      <button
        type="button"
        className="lm-icon-btn c-hide-mobile"
        aria-label="Zoom in"
        title="Zoom in"
        onClick={onZoomIn}
      >
        <Plus size={15} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="lm-icon-btn c-hide-mobile"
        aria-label="Zoom out"
        title="Zoom out"
        onClick={onZoomOut}
      >
        <Minus size={15} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="lm-icon-btn c-hide-mobile"
        aria-label="Reset camera to Spawn"
        title="Reset to Spawn"
        onClick={onResetCamera}
      >
        <Home size={14} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="lm-icon-btn c-hide-mobile"
        aria-label="Take screenshot"
        title="Take screenshot"
        onClick={onScreenshot}
      >
        <Camera size={14} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="lm-icon-btn c-hide-mobile"
        aria-label="Copy share link"
        title="Copy share link"
        onClick={onCopyPermalink}
      >
        <Link2 size={14} aria-hidden="true" />
      </button>

      <button
        type="button"
        className="lm-icon-btn c-hide-mobile"
        aria-label={isFullscreen ? "Exit fullscreen" : "Enter fullscreen"}
        aria-pressed={isFullscreen}
        title={isFullscreen ? "Exit fullscreen" : "Fullscreen"}
        onClick={onToggleFullscreen}
      >
        {isFullscreen ? (
          <Minimize2 size={14} aria-hidden="true" />
        ) : (
          <Maximize2 size={14} aria-hidden="true" />
        )}
      </button>
    </>
  );
}
