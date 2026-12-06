import * as THREE from "three";
import { GLTFLoader } from "three/examples/jsm/loaders/GLTFLoader.js";
import { FACTIONS } from "#engine/data/factions.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { FactionId, UnitKind } from "#engine/types/state.ts";
import type { AssetManifest } from "#shared/contract.ts";
import {
  createProceduralResourceMesh,
  createProceduralUnitMesh,
} from "./procedural-pieces.ts";

type Piece = { kind: UnitKind; faction: FactionId } | { kind: ResourceType };
type Models = AssetManifest["models"];
const UNIT_SIZE = { character: 1.04, mech: 1.09, worker: 0.6 };
const BASE_RADIUS = { character: 0.32, mech: 0.38, worker: 0.17 };

// The private exports use different units and origins. Keep their proportions and
// put each foot, wheel, or resource on the board, inside its territory.
function fitPiece(body: THREE.Group, piece: Piece) {
  const box = new THREE.Box3().setFromObject(body);
  const size = box.getSize(new THREE.Vector3());
  const extent = Math.max(size.x, size.y, size.z);
  if (!Number.isFinite(extent) || extent <= 0)
    throw new Error("Empty piece geometry");
  const isUnit = "faction" in piece;
  const scale = (isUnit ? UNIT_SIZE[piece.kind] : 0.37) / extent;
  const center = box.getCenter(new THREE.Vector3());
  body.scale.multiplyScalar(scale);
  body.position.set(-center.x * scale, -box.min.y * scale, -center.z * scale);
  const group = new THREE.Group();
  group.add(body);
  if (isUnit) {
    const r = BASE_RADIUS[piece.kind];
    const base = new THREE.Mesh(
      new THREE.CylinderGeometry(r * 0.96, r, 0.047, 32),
      new THREE.MeshStandardMaterial({
        color: FACTIONS[piece.faction].colorHex,
        metalness: 0.12,
        roughness: 0.68,
      }),
    );
    base.position.y = 0.025;
    body.position.y += 0.047;
    group.add(base);
  }
  group.traverse((object) => {
    if (object instanceof THREE.Mesh) {
      object.castShadow = true;
      object.receiveShadow = true;
    }
  });
  return group;
}

function prepareOriginal(body: THREE.Group, piece: Piece) {
  // The Steam ingot widens toward local -Z. Rest that face on the table.
  if (piece.kind === "metal") body.rotateX(-Math.PI / 2);
  body.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const materials: unknown[] = Array.isArray(child.material)
      ? child.material
      : [child.material];
    for (const mat of materials) {
      if (!(mat instanceof THREE.MeshStandardMaterial)) continue;
      if (piece.kind === "worker")
        mat.color.lerp(new THREE.Color(FACTIONS[piece.faction].colorHex), 0.45);
      if (mat.map) {
        mat.map.colorSpace = THREE.SRGBColorSpace;
        mat.emissiveMap = mat.map;
        mat.emissive.set("#ffffff");
      } else mat.emissive.copy(mat.color);
      mat.emissiveIntensity = 0.09;
      mat.roughness = THREE.MathUtils.clamp(mat.roughness, 0.28, 0.86);
      mat.metalness = THREE.MathUtils.clamp(mat.metalness, 0.03, 0.78);
    }
  });
}

// Scene instances share immutable prototype geometry/materials. Release the
// originals only when the whole perspective renderer unmounts.
function releasePrototype(group: THREE.Group) {
  const assets = new Set<{ dispose: () => void }>();
  group.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    const geometry: unknown = child.geometry;
    if (geometry instanceof THREE.BufferGeometry) assets.add(geometry);
    const list: unknown[] = Array.isArray(child.material)
      ? child.material
      : [child.material];
    for (const mat of list) {
      if (!(mat instanceof THREE.Material)) continue;
      assets.add(mat);
      for (const value of Object.values(mat))
        if (value instanceof THREE.Texture) assets.add(value);
    }
  });
  for (const asset of assets) asset.dispose();
}

export function createModelAssetLibrary(
  onLoaded: () => void,
  onError: (message: string) => void,
) {
  const loader = new GLTFLoader();
  const prototypes = new Map<string, THREE.Group>();
  const attempted = new Set<string>();
  let disposed = false;
  async function load(piece: Piece, url: string) {
    let source: THREE.Group | undefined;
    try {
      const gltf = await loader.loadAsync(url);
      source = gltf.scene;
      if (disposed) {
        releasePrototype(source);
        return;
      }
      prepareOriginal(source, piece);
      prototypes.set(url, fitPiece(source, piece));
      onLoaded();
    } catch {
      if (source) releasePrototype(source);
      const name =
        "faction" in piece
          ? `${FACTIONS[piece.faction].name} ${piece.kind}`
          : piece.kind;
      if (!disposed) onError(`Could not load the ${name} miniature.`);
    }
  }
  function prototype(piece: Piece, models: Models) {
    const key =
      "faction" in piece
        ? `${piece.kind === "character" ? "char" : piece.kind}_${piece.faction}`
        : `res_${piece.kind}`;
    const url = models?.[key]?.url;
    if (url !== undefined) {
      const loaded = prototypes.get(url);
      if (loaded) return loaded;
      if (!attempted.has(url)) {
        attempted.add(url);
        void load(piece, url);
      }
    }
    let procedural = prototypes.get(key);
    if (!procedural) {
      const body =
        "faction" in piece
          ? createProceduralUnitMesh(piece.kind, piece.faction)
          : createProceduralResourceMesh(piece.kind);
      procedural = fitPiece(body, piece);
      prototypes.set(key, procedural);
    }
    return procedural;
  }
  return {
    prototype,
    dispose: () => {
      disposed = true;
      for (const model of prototypes.values()) releasePrototype(model);
      prototypes.clear();
    },
  };
}
