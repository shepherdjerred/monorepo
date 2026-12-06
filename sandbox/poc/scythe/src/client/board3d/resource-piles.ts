import * as THREE from "three";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { getResourcesOnHex } from "#engine/rules/control.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { CanonicalGameState } from "#engine/types/state.ts";
import type { AssetManifest } from "#shared/contract.ts";
import { hexToWorldXZ } from "./board-3d-camera.ts";
import type { createModelAssetLibrary } from "./board-3d-models.ts";

function addPile(
  group: THREE.Group,
  prototype: THREE.Group,
  pile: {
    count: number;
    x: number;
    z: number;
    width: number;
    size: THREE.Vector3;
  },
) {
  const { count, x, z, width, size } = pile;
  const columns = width >= 0.65 && count > 1 ? 2 : 1;
  const rows = Math.min(2, Math.ceil(count / columns));
  const capacity = columns * rows;
  for (let i = 0; i < count; i++) {
    const piece = prototype.clone();
    const row = Math.floor((i % capacity) / columns);
    const column = i % columns;
    const spread = (column - (columns - 1) / 2) * (size.x + 0.012);
    piece.position.set(
      x + spread,
      0.025 + Math.floor(i / capacity) * size.y,
      z + (row - (rows - 1) / 2) * (size.z + 0.012),
    );
    group.add(piece);
  }
}

export function createResourcePiles() {
  const group = new THREE.Group();
  const sizes = new WeakMap<THREE.Group, THREE.Vector3>();
  function sync(
    board: CanonicalGameState,
    models: AssetManifest["models"],
    library: ReturnType<typeof createModelAssetLibrary>,
  ) {
    group.clear();
    for (const hex of BOARD_HEXES) {
      const counts = new Map<ResourceType, number>();
      for (const res of getResourcesOnHex(board, hex.id))
        counts.set(res.type, (counts.get(res.type) ?? 0) + 1);
      if (counts.size === 0) continue;
      const center = hexToWorldXZ(hex.id);
      const front =
        hex.isTunnel || board.encounterTokens.includes(hex.id) ? 0.31 : 0.65;
      const width = Math.min(0.86, 2 / counts.size);
      for (const [index, [kind, count]] of [...counts].entries()) {
        const prototype = library.prototype({ kind }, models);
        let size = sizes.get(prototype);
        if (size === undefined) {
          size = new THREE.Box3()
            .setFromObject(prototype)
            .getSize(new THREE.Vector3());
          sizes.set(prototype, size);
        }
        addPile(group, prototype, {
          count,
          x: center.x + (index - (counts.size - 1) / 2) * width,
          z: center.z + front,
          width,
          size,
        });
      }
    }
  }
  return { group, sync };
}
