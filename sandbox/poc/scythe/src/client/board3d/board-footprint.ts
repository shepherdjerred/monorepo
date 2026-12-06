import * as THREE from "three";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { clearGroup } from "./board-3d-camera.ts";
import { createBoardPerimeter } from "./board-perimeter.ts";

export function updateBoardOutline(
  {
    perimeter,
    grid,
    ground,
    markers,
  }: {
    perimeter: THREE.Group;
    grid: THREE.Group;
    ground: THREE.Group;
    markers: readonly { hexId: string; pickMesh: THREE.Mesh }[];
  },
  active: readonly string[],
  visible: ReadonlySet<string>,
) {
  clearGroup(perimeter);
  perimeter.add(createBoardPerimeter(visible));
  for (const mesh of grid.children) mesh.visible = visible.has(mesh.name);
  // Three raycasts against invisible objects too. Disable their pick layer explicitly.
  for (const { hexId, pickMesh } of markers)
    pickMesh.layers.set(visible.has(hexId) ? 0 : 1);
  for (const hex of BOARD_HEXES) {
    if (!hex.homeFaction) continue;
    const home = ground.getObjectByName(`home-${hex.homeFaction}`);
    if (
      home instanceof THREE.Mesh &&
      home.material instanceof THREE.MeshStandardMaterial
    ) {
      home.visible = visible.has(hex.id);
      home.material.color.set(
        active.includes(hex.homeFaction)
          ? FACTIONS[hex.homeFaction].colorHex
          : "#554d40",
      );
    }
  }
}

export function visibleHex(id: string | null, footprint: ReadonlySet<string>) {
  return id !== null && footprint.has(id) ? id : null;
}
