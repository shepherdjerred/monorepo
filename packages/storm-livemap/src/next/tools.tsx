import { Tooltip } from "@shepherdjerred/storm-theme/react";
import {
  Camera,
  Compass,
  House,
  Link2,
  LocateFixed,
  Maximize,
  Minimize,
  Minus,
  Plus,
} from "lucide-react";
import type { ReactNode } from "react";
import type { MapSummary, ViewMode } from "#src/engine/livemap-contract.ts";

export function Tool({
  label,
  onClick,
  children,
}: {
  readonly label: string;
  readonly onClick: () => void;
  /** The icon. */
  readonly children: ReactNode;
}): React.JSX.Element {
  return (
    <Tooltip content={label} kind="label">
      <button type="button" className="lmTool" onClick={onClick}>
        {children}
      </button>
    </Tooltip>
  );
}

/** Flying takes a keyboard and a mouse, which only-touch devices lack. */
const POINTS_PRECISELY = "(any-pointer: fine)";

/** The views a world allows on this device. */
export function usableViews(map: MapSummary | undefined): readonly ViewMode[] {
  const views: ViewMode[] = [];
  if (map?.flatView !== false) {
    views.push("flat");
  }
  if (map?.perspectiveView !== false) {
    views.push("perspective");
  }
  if (
    map?.freeFlightView !== false &&
    globalThis.matchMedia(POINTS_PRECISELY).matches
  ) {
    views.push("free");
  }
  return views;
}

const VIEWS: readonly { readonly mode: ViewMode; readonly label: string }[] = [
  { mode: "flat", label: "2D" },
  { mode: "perspective", label: "3D" },
  { mode: "free", label: "Fly" },
];

export function Tools({
  views,
  viewMode,
  isFullscreen,
  onZoomIn,
  onZoomOut,
  onResetNorth,
  onResetCamera,
  onLocateMe,
  onSetViewMode,
  onScreenshot,
  onCopyPermalink,
  onToggleFullscreen,
}: {
  /** The views this world and device can use. */
  readonly views: readonly ViewMode[];
  readonly viewMode: ViewMode;
  readonly isFullscreen: boolean;
  readonly onZoomIn: () => void;
  readonly onZoomOut: () => void;
  readonly onResetNorth: () => void;
  readonly onResetCamera: () => void;
  readonly onLocateMe: () => void;
  readonly onSetViewMode: (mode: ViewMode) => void;
  readonly onScreenshot: () => void;
  readonly onCopyPermalink: () => void;
  readonly onToggleFullscreen: () => void;
}): React.JSX.Element {
  return (
    <div className="lmTools">
      <div className="lmToolGroup" role="group" aria-label="Camera">
        <Tool label="Zoom in" onClick={onZoomIn}>
          <Plus size={16} aria-hidden="true" />
        </Tool>
        <Tool label="Zoom out" onClick={onZoomOut}>
          <Minus size={16} aria-hidden="true" />
        </Tool>
        <Tool label="Point north" onClick={onResetNorth}>
          <Compass size={16} aria-hidden="true" />
        </Tool>
      </div>
      <div className="lmToolGroup" role="group" aria-label="Places">
        <Tool label="Go to spawn" onClick={onResetCamera}>
          <House size={16} aria-hidden="true" />
        </Tool>
        <Tool label="Find me" onClick={onLocateMe}>
          <LocateFixed size={16} aria-hidden="true" />
        </Tool>
      </div>
      <div className="lmToolGroup" role="group" aria-label="View">
        {VIEWS.filter(({ mode }) => views.includes(mode)).map(
          ({ mode, label }) => (
            <button
              key={mode}
              type="button"
              className="lmTool"
              aria-pressed={viewMode === mode}
              onClick={() => {
                onSetViewMode(mode);
              }}
            >
              {label}
            </button>
          ),
        )}
      </div>
      <div className="lmToolGroup" role="group" aria-label="Share">
        <Tool label="Take a picture" onClick={onScreenshot}>
          <Camera size={16} aria-hidden="true" />
        </Tool>
        <Tool label="Copy link to this view" onClick={onCopyPermalink}>
          <Link2 size={16} aria-hidden="true" />
        </Tool>
        <Tool
          label={isFullscreen ? "Leave full screen" : "Full screen"}
          onClick={onToggleFullscreen}
        >
          {isFullscreen ? (
            <Minimize size={16} aria-hidden="true" />
          ) : (
            <Maximize size={16} aria-hidden="true" />
          )}
        </Tool>
      </div>
    </div>
  );
}
