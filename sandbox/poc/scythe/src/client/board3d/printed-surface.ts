import * as THREE from "three";
import { PRINT_BOUNDS } from "#client/board/board-print.ts";
import { WORLD_SCALE } from "#client/board3d/board-3d-camera.ts";

export function createPrintedSurface(anisotropy: number) {
  const geo = new THREE.PlaneGeometry(
    PRINT_BOUNDS.width * WORLD_SCALE,
    PRINT_BOUNDS.height * WORLD_SCALE,
  );
  geo.rotateX(-Math.PI / 2);
  const material = new THREE.MeshBasicMaterial({
    transparent: true,
    depthWrite: false,
  });
  const mesh = new THREE.Mesh(geo, material);
  mesh.position.set(
    (PRINT_BOUNDS.left + PRINT_BOUNDS.width / 2) * WORLD_SCALE,
    0.014,
    (PRINT_BOUNDS.top + PRINT_BOUNDS.height / 2) * WORLD_SCALE,
  );
  mesh.renderOrder = -1;
  let source: HTMLCanvasElement | undefined;
  return {
    mesh,
    sync: (image: HTMLCanvasElement) => {
      if (source === image) return;
      source = image;
      material.map?.dispose();
      material.map = new THREE.CanvasTexture(image);
      material.map.colorSpace = THREE.SRGBColorSpace;
      material.map.anisotropy = anisotropy;
      material.needsUpdate = true;
    },
    dispose: () => {
      material.map?.dispose();
      material.dispose();
      geo.dispose();
    },
  };
}
