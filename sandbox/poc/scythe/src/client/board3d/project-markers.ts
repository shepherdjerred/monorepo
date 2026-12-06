import type * as THREE from "three";
import type { Board3DSceneController } from "#client/board3d/board-3d-scene.ts";
import type { HexId } from "#engine/types/state.ts";
import { positionMarker } from "#client/board/territory-overlay.tsx";

export function projectPinsToDom(params: {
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
  const radius = params.sceneCtrl.markerRadius(params.camera, params.width);
  for (const marker of markers)
    positionMarker(
      params.pinElements,
      marker.hexId,
      { x: marker.screenX, y: marker.screenY, visible: marker.visible },
      radius,
    );
}
