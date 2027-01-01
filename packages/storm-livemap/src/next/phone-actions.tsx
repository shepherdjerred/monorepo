import {
  Box,
  Camera,
  Compass,
  Copy,
  House,
  Link2,
  LocateFixed,
  Map as MapIcon,
  Maximize,
  SlidersHorizontal,
} from "lucide-react";
import type { ViewMode } from "#src/engine/livemap-contract.ts";
import type { LiveMapActions } from "#src/engine/use-livemap-actions.ts";
import type { MapAction } from "#src/next/find.ts";

/** What the phone layout's search can do, besides finding things. */
export function phoneActions({
  actions,
  otherView,
  onSetViewMode,
  onMap,
  onShowSettings,
}: {
  readonly actions: LiveMapActions;
  /** The view to switch to, where the world has more than one. */
  readonly otherView: ViewMode | null;
  readonly onSetViewMode: (view: ViewMode) => void;
  /** Leaves the search first, for what changes the map behind it. */
  readonly onMap: (run: () => void) => () => void;
  readonly onShowSettings: () => void;
}): readonly MapAction[] {
  return [
    ...(otherView === null
      ? []
      : [
          {
            id: "view",
            label:
              otherView === "perspective" ? "Switch to 3D" : "Switch to 2D",
            words: "view tilt flat top down",
            scope: "view" as const,
            icon:
              otherView === "perspective" ? (
                <Box size={18} />
              ) : (
                <MapIcon size={18} />
              ),
            run: onMap(() => {
              onSetViewMode(otherView);
            }),
          },
        ]),
    {
      id: "north",
      label: "Point north",
      words: "compass rotate face",
      scope: "view",
      icon: <Compass size={18} />,
      run: onMap(actions.resetNorth),
    },
    {
      id: "me",
      label: "Find me",
      words: "my location where am i",
      scope: "view",
      icon: <LocateFixed size={18} />,
      run: onMap(actions.locateMe),
    },
    {
      id: "spawn",
      label: "Go to spawn",
      words: "home reset camera",
      scope: "view",
      icon: <House size={18} />,
      run: onMap(actions.resetCamera),
    },
    {
      id: "link",
      label: "Copy link to this view",
      words: "share url",
      scope: "share",
      icon: <Link2 size={18} />,
      run: actions.copyPermalink,
    },
    {
      id: "picture",
      label: "Take a picture",
      words: "screenshot photo image",
      scope: "share",
      icon: <Camera size={18} />,
      run: actions.screenshot,
    },
    {
      id: "ip",
      label: "Copy server IP",
      words: "address join play",
      scope: "share",
      icon: <Copy size={18} />,
      run: actions.copyServerIp,
    },
    // iPhones can't show a page in full screen.
    ...(document.fullscreenEnabled
      ? [
          {
            id: "fullscreen",
            label: actions.isFullscreen ? "Leave full screen" : "Full screen",
            words: "fullscreen maximise",
            scope: "view" as const,
            icon: <Maximize size={18} />,
            run: onMap(actions.toggleFullscreen),
          },
        ]
      : []),
    {
      id: "display",
      label: "Display settings",
      words: "dark light season theme sunlight night chunk detail quality",
      scope: "view",
      icon: <SlidersHorizontal size={18} />,
      run: onShowSettings,
    },
  ];
}
