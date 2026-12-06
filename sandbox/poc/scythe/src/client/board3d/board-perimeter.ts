import * as THREE from "three";
import { outerEdges } from "#client/board/board-footprint.ts";
import { WORLD_SCALE } from "#client/board3d/board-3d-camera.ts";

export function createBoardPerimeter(
  visible: ReadonlySet<string>,
): THREE.Group {
  const pose = new THREE.Object3D();
  const rails: { matrix: THREE.Matrix4; color: THREE.Color }[] = [];
  for (const [a, b] of outerEdges(visible)) {
    const dx = (b.x - a.x) * WORLD_SCALE,
      dz = (b.y - a.y) * WORLD_SCALE;
    pose.rotation.y = -Math.atan2(dz, dx);
    for (const [y, height, depth, color] of [
      [0.038, 0.075, 0.13, "#483925"],
      [0.084, 0.026, 0.065, "#dbc48b"],
    ] as const) {
      pose.position.set(
        ((a.x + b.x) * WORLD_SCALE) / 2,
        y,
        ((a.y + b.y) * WORLD_SCALE) / 2,
      );
      pose.scale.set(Math.hypot(dx, dz) + 0.04, height, depth);
      pose.updateMatrix();
      rails.push({
        matrix: pose.matrix.clone(),
        color: new THREE.Color(color),
      });
    }
  }
  const mesh = new THREE.InstancedMesh(
    new THREE.BoxGeometry(),
    new THREE.MeshStandardMaterial({ roughness: 0.88 }),
    rails.length,
  );
  rails.forEach(({ matrix, color }, index) => {
    mesh.setMatrixAt(index, matrix);
    mesh.setColorAt(index, color);
  });
  mesh.receiveShadow = true;
  return new THREE.Group().add(mesh);
}
