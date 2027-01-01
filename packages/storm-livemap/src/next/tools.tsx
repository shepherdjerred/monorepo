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

function Tool({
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

const VIEWS: readonly {
  readonly mode: ViewMode;
  readonly label: string;
  readonly offered: (map: MapSummary) => boolean;
}[] = [
  { mode: "flat", label: "2D", offered: (map) => map.flatView },
  { mode: "perspective", label: "3D", offered: (map) => map.perspectiveView },
  { mode: "free", label: "Fly", offered: (map) => map.freeFlightView },
];

export function Tools({
  activeMap,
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
  readonly activeMap: MapSummary | undefined;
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
        {VIEWS.filter(
          ({ offered }) => activeMap === undefined || offered(activeMap),
        ).map(({ mode, label }) => (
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
        ))}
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
