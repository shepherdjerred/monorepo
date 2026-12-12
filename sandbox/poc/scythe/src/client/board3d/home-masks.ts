import * as THREE from "three";
import { homeArtPatches, type BoardPlate } from "#client/board/home-art.ts";
import {
  disposeObjectSubtree,
  STITCHED_BOARD_METRICS,
} from "#client/board3d/board-3d-camera.ts";

export function mountPaintedHomeMasks(
  mesh: THREE.Mesh,
  tex: THREE.Texture,
  layout: BoardPlate,
  masks: Map<string, THREE.Mesh[]>,
) {
  const source: unknown = tex.image;
  if (!(source instanceof HTMLImageElement))
    throw new TypeError("Expected a loaded board image");
  const tiled = typeof layout === "object";
  const width = STITCHED_BOARD_METRICS.width / (tiled ? 4 : 1);
  const height = STITCHED_BOARD_METRICS.height / (tiled ? 2 : 1);
  // A change of texture resolution replaces the masks painted from this plate.
  for (const [faction, covers] of masks) {
    masks.set(
      faction,
      covers.filter((cover) => {
        if (cover.parent !== mesh) return true;
        if (cover.material instanceof THREE.MeshStandardMaterial)
          cover.material.map?.dispose();
        mesh.remove(cover);
        disposeObjectSubtree(cover);
        return false;
      }),
    );
  }
  for (const p of homeArtPatches(source, source.width, source.height, layout)) {
    const map = new THREE.CanvasTexture(p.canvas);
    map.colorSpace = THREE.SRGBColorSpace;
    const geometry = new THREE.PlaneGeometry(
      p.width * width,
      p.height * height,
    );
    geometry.rotateX(-Math.PI / 2);
    const cover = new THREE.Mesh(
      geometry,
      new THREE.MeshStandardMaterial({
        map,
        color: "#f2eee6",
        roughness: 0.9,
        metalness: 0.02,
        transparent: true,
        depthWrite: false,
      }),
    );
    cover.receiveShadow = true;
    cover.position.set((p.u - 0.5) * width, 0.003, (p.v - 0.5) * height);
    mesh.add(cover);
    const list = masks.get(p.faction) ?? [];
    list.push(cover);
    masks.set(p.faction, list);
  }
}
