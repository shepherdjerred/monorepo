import * as THREE from "three";
import { FACTIONS } from "#engine/data/factions.ts";
import type { FactionId, UnitKind } from "#engine/types/state.ts";
import type { ResourceType } from "#engine/types/effects.ts";

const RESOURCE_COLORS: Readonly<Record<ResourceType, string>> = {
  food: "#d97706",
  wood: "#854d27",
  metal: "#94a3b8",
  oil: "#2d333b",
};

export function createProceduralUnitMesh(
  kind: UnitKind,
  faction: FactionId,
): THREE.Group {
  const group = new THREE.Group();
  const color = FACTIONS[faction].colorHex;
  const mat = new THREE.MeshStandardMaterial({
    color,
    emissive: color,
    emissiveIntensity: 0.11,
    metalness: kind === "mech" ? 0.52 : 0.16,
    roughness: kind === "mech" ? 0.4 : 0.58,
  });
  if (kind === "character") {
    const body = new THREE.Mesh(
      new THREE.CylinderGeometry(0.14, 0.22, 0.78, 12),
      mat,
    );
    body.position.y = 0.39;
    const head = new THREE.Mesh(new THREE.SphereGeometry(0.14, 12, 10), mat);
    head.position.y = 0.88;
    const crown = new THREE.Mesh(
      new THREE.TorusGeometry(0.14, 0.028, 8, 16),
      new THREE.MeshStandardMaterial({
        color: "#f4c45c",
        emissive: "#6b5218",
        emissiveIntensity: 0.1,
        metalness: 0.8,
        roughness: 0.25,
      }),
    );
    crown.rotation.x = Math.PI / 2;
    crown.position.y = 0.98;
    group.add(body, head, crown);
  } else if (kind === "mech") {
    const legs = new THREE.Mesh(new THREE.BoxGeometry(0.36, 0.46, 0.28), mat);
    legs.position.y = 0.23;
    const torso = new THREE.Mesh(
      new THREE.CylinderGeometry(0.24, 0.2, 0.48, 8),
      mat,
    );
    torso.position.y = 0.68;
    const turret = new THREE.Mesh(
      new THREE.BoxGeometry(0.32, 0.22, 0.34),
      new THREE.MeshStandardMaterial({
        color: "#57534e",
        emissive: "#292524",
        emissiveIntensity: 0.1,
        metalness: 0.65,
        roughness: 0.38,
      }),
    );
    turret.position.y = 0.96;
    group.add(legs, torso, turret);
  } else {
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(0.12, 0.16, 0.36, 10),
      mat,
    );
    base.position.y = 0.18;
    const cap = new THREE.Mesh(new THREE.SphereGeometry(0.11, 10, 8), mat);
    cap.position.y = 0.42;
    group.add(base, cap);
  }
  group.traverse((c) => {
    if (c instanceof THREE.Mesh) {
      c.castShadow = true;
      c.receiveShadow = true;
    }
  });
  return group;
}

export function createProceduralResourceMesh(type: ResourceType): THREE.Group {
  const group = new THREE.Group();
  const mat = new THREE.MeshStandardMaterial({
    color: RESOURCE_COLORS[type],
    emissive: RESOURCE_COLORS[type],
    emissiveIntensity: 0.1,
    metalness: type === "metal" ? 0.75 : type === "oil" ? 0.48 : 0.1,
    roughness: type === "metal" ? 0.32 : 0.64,
  });
  const mesh =
    type === "oil"
      ? new THREE.Mesh(new THREE.CylinderGeometry(0.11, 0.11, 0.26, 12), mat)
      : type === "wood"
        ? new THREE.Mesh(new THREE.CylinderGeometry(0.08, 0.08, 0.28, 8), mat)
        : type === "metal"
          ? new THREE.Mesh(new THREE.BoxGeometry(0.24, 0.14, 0.16), mat)
          : new THREE.Mesh(new THREE.SphereGeometry(0.13, 10, 8), mat);
  mesh.position.y = type === "metal" ? 0.07 : 0.13;
  if (type === "wood") {
    mesh.rotation.z = Math.PI / 2;
    mesh.position.y = 0.08;
  }
  mesh.castShadow = true;
  mesh.receiveShadow = true;
  group.add(mesh);
  return group;
}
