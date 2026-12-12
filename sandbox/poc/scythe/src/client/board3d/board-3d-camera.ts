import * as THREE from "three";
import { MapControls } from "three/examples/jsm/controls/MapControls.js";
import { frameClearance } from "#client/board/frame-clearance.ts";
import {
  BOARD_HEXES,
  HEX_RADIUS,
  getHexPixelCenter,
  getHexPolygonPoints,
  isRiverBetween,
} from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import type { EdgeDir, HexId, TerrainId } from "#engine/types/state.ts";

export const WORLD_SCALE = 1 / 48;
export const HEX_WORLD_R = HEX_RADIUS * WORLD_SCALE;

export function hexToWorldXZ(hexId: HexId): {
  readonly x: number;
  readonly z: number;
} {
  const px = getHexPixelCenter(hexId);
  return { x: px.x * WORLD_SCALE, z: px.y * WORLD_SCALE };
}

export const STITCHED_BOARD_METRICS = {
  width: 3816.7 * WORLD_SCALE,
  height: 2184.6 * WORLD_SCALE,
  centerX: 686.5 * WORLD_SCALE,
  centerZ: 541.4 * WORLD_SCALE,
} as const;

export const PLAYABLE_BOARD_METRICS = {
  width: 1520 * WORLD_SCALE,
  height: 1100 * WORLD_SCALE,
  centerX: 748.5 * WORLD_SCALE,
  centerZ: 532.8 * WORLD_SCALE,
} as const;

export type CameraPreset = "civ" | "top" | "fit";

export type BoardCameraController = {
  readonly controls: MapControls;
  readonly applyPreset: (params: {
    readonly preset: CameraPreset;
    readonly aspect: number;
    readonly immediate?: boolean | undefined;
  }) => void;
  readonly zoomBy: (factor: number) => void;
  readonly focusArea: (area: {
    x: number;
    y: number;
    width: number;
    height: number;
  }) => void;
  readonly update: (deltaSec: number) => void;
  readonly dispose: () => void;
};

type CameraTween = {
  readonly startPos: THREE.Vector3;
  readonly endPos: THREE.Vector3;
  readonly startTarget: THREE.Vector3;
  readonly endTarget: THREE.Vector3;
  readonly durationSec: number;
  elapsedSec: number;
};

const MIN_DISTANCE = 5.5;
const MAX_DISTANCE = 44;
const CIV_POLAR_ANGLE = 0.72;
const TOP_POLAR_ANGLE = 0.04;
const PAN_BOUNDS = {
  minX: PLAYABLE_BOARD_METRICS.centerX - 18,
  maxX: PLAYABLE_BOARD_METRICS.centerX + 18,
  minZ: PLAYABLE_BOARD_METRICS.centerZ - 14,
  maxZ: PLAYABLE_BOARD_METRICS.centerZ + 14,
} as const;

const TERRAIN_COLORS: Readonly<Record<TerrainId, string>> = {
  forest: "#28482e",
  farm: "#c29537",
  mountain: "#5f6873",
  tundra: "#738fa8",
  village: "#8c5c3e",
  lake: "#1d4f7d",
  factory: "#9e692c",
  home: "#403930",
};
const EDGE_VERTEX_INDEX: Readonly<Record<EdgeDir, readonly [number, number]>> =
  {
    E: [0, 1],
    SE: [1, 2],
    SW: [2, 3],
    W: [3, 4],
    NW: [4, 5],
    NE: [5, 0],
  };
const EDGE_DIRS: readonly EdgeDir[] = ["NW", "W", "SW", "NE", "E", "SE"];

function clampTarget(target: THREE.Vector3): void {
  target.x = THREE.MathUtils.clamp(target.x, PAN_BOUNDS.minX, PAN_BOUNDS.maxX);
  target.z = THREE.MathUtils.clamp(target.z, PAN_BOUNDS.minZ, PAN_BOUNDS.maxZ);
  target.y = 0;
}

function computeFitDistance(params: {
  readonly fovDeg: number;
  readonly aspect: number;
  readonly polarAngle: number;
}): number {
  const safeAspect = Math.max(params.aspect, 0.5);
  const halfFovV = THREE.MathUtils.degToRad(params.fovDeg * 0.5);
  const tanHalfV = Math.tan(halfFovV);
  const distH = (PLAYABLE_BOARD_METRICS.width * 0.52) / (tanHalfV * safeAspect);
  const distV =
    (PLAYABLE_BOARD_METRICS.height * 0.56) /
    (tanHalfV * Math.max(0.58, Math.cos(params.polarAngle)));
  return THREE.MathUtils.clamp(
    Math.max(distH, distV),
    MIN_DISTANCE,
    MAX_DISTANCE,
  );
}

function positionFromSpherical(params: {
  readonly target: THREE.Vector3;
  readonly distance: number;
  readonly polarAngle: number;
  readonly azimuthAngle: number;
}): THREE.Vector3 {
  const sinPhi = Math.sin(params.polarAngle);
  return new THREE.Vector3(
    params.target.x + params.distance * sinPhi * Math.sin(params.azimuthAngle),
    params.target.y + params.distance * Math.cos(params.polarAngle),
    params.target.z + params.distance * sinPhi * Math.cos(params.azimuthAngle),
  );
}

export function createPointyHexShape(radius: number): THREE.Shape {
  const shape = new THREE.Shape();
  for (let i = 0; i < 6; i += 1) {
    const angle = ((60 * i - 30) * Math.PI) / 180;
    const x = radius * Math.cos(angle);
    const y = -radius * Math.sin(angle);
    if (i === 0) shape.moveTo(x, y);
    else shape.lineTo(x, y);
  }
  shape.closePath();
  return shape;
}

export function addHexRing(
  group: THREE.Group,
  hexId: HexId,
  radii: readonly [number, number],
  style: {
    readonly color: string;
    readonly opacity: number;
    readonly y: number;
  },
): void {
  const outer = createPointyHexShape(radii[1]);
  if (radii[0] > 0) outer.holes.push(createPointyHexShape(radii[0]));
  const geo = new THREE.ShapeGeometry(outer);
  geo.rotateX(-Math.PI / 2);
  const mesh = new THREE.Mesh(
    geo,
    new THREE.MeshBasicMaterial({
      color: style.color,
      transparent: true,
      opacity: style.opacity,
      side: THREE.DoubleSide,
      depthWrite: false,
    }),
  );
  const pos = hexToWorldXZ(hexId);
  mesh.name = hexId;
  mesh.position.set(pos.x, style.y, pos.z);
  group.add(mesh);
}

export function createHexGridGroup(): THREE.Group {
  const group = new THREE.Group();
  for (const hex of BOARD_HEXES) {
    addHexRing(group, hex.id, [HEX_WORLD_R * 0.96, HEX_WORLD_R * 0.99], {
      color: "#e8dcc2",
      opacity: 0.22,
      y: 0.011,
    });
  }
  return group;
}

function addProceduralHexRivers(params: {
  readonly group: THREE.Group;
  readonly hexId: HexId;
  readonly neighbors: Readonly<Partial<Record<EdgeDir, HexId>>>;
  readonly riverEdges: readonly EdgeDir[];
  readonly drawn: Set<string>;
  readonly riverMat: THREE.Material;
}): void {
  const pts = getHexPolygonPoints(params.hexId, HEX_RADIUS);
  for (const dir of EDGE_DIRS) {
    const nbId = params.neighbors[dir];
    const hasRiver =
      params.riverEdges.includes(dir) ||
      (nbId !== undefined && isRiverBetween(params.hexId, nbId));
    const key =
      nbId === undefined
        ? `${params.hexId}:${dir}`
        : params.hexId < nbId
          ? `${params.hexId}:${nbId}`
          : `${nbId}:${params.hexId}`;
    if (!hasRiver || params.drawn.has(key)) continue;
    params.drawn.add(key);
    const [i0, i1] = EDGE_VERTEX_INDEX[dir];
    const p0 = pts[i0];
    const p1 = pts[i1];
    if (p0 === undefined || p1 === undefined) continue;
    const dx = (p1.x - p0.x) * WORLD_SCALE;
    const dz = (p1.y - p0.y) * WORLD_SCALE;
    const bar = new THREE.Mesh(
      new THREE.BoxGeometry(Math.hypot(dx, dz), 0.03, 0.12),
      params.riverMat,
    );
    bar.position.set(
      (p0.x + p1.x) * 0.5 * WORLD_SCALE,
      0.015,
      (p0.y + p1.y) * 0.5 * WORLD_SCALE,
    );
    bar.rotation.y = -Math.atan2(dz, dx);
    params.group.add(bar);
  }
}

export function createProceduralBoardGroup(): THREE.Group {
  const group = new THREE.Group();
  const hexGeo = new THREE.ShapeGeometry(
    createPointyHexShape(HEX_WORLD_R * 0.94),
  );
  hexGeo.rotateX(-Math.PI / 2);
  const drawn = new Set<string>();
  const riverMat = new THREE.MeshStandardMaterial({
    color: "#2b7ec4",
    roughness: 0.3,
    metalness: 0.15,
  });
  for (const hex of BOARD_HEXES) {
    const fill =
      hex.terrain === "home" && hex.homeFaction !== null
        ? FACTIONS[hex.homeFaction].colorHex
        : TERRAIN_COLORS[hex.terrain];
    const tile = new THREE.Mesh(
      hexGeo,
      new THREE.MeshStandardMaterial({
        color: fill,
        roughness: 0.85,
        metalness: 0.06,
      }),
    );
    const pos = hexToWorldXZ(hex.id);
    tile.position.set(pos.x, 0.004, pos.z);
    tile.receiveShadow = true;
    if (hex.homeFaction !== null) tile.name = `home-${hex.homeFaction}`;
    group.add(tile);
    addProceduralHexRivers({
      group,
      hexId: hex.id,
      neighbors: hex.neighbors,
      riverEdges: hex.riverEdges,
      drawn,
      riverMat,
    });
  }
  return group;
}

export type TabletopSurface = {
  readonly boardSurfaceGroup: THREE.Group;
  readonly tileMeshes: ReadonlyMap<string, THREE.Mesh>;
  readonly fallbackBoardMesh: THREE.Mesh;
};

const BOARD_TILE_COLS = 4;
const BOARD_TILE_ROWS = 2;

export function createTabletopLightsAndSlab(
  scene: THREE.Scene,
): TabletopSurface {
  const { width, height, centerX, centerZ } = STITCHED_BOARD_METRICS;
  const sun = new THREE.DirectionalLight("#fff2d6", 2.2);
  sun.position.set(centerX - 14, 28, centerZ + 16);
  sun.target.position.set(centerX, 0, centerZ);
  sun.castShadow = true;
  sun.shadow.mapSize.set(2048, 2048);
  Object.assign(sun.shadow.camera, {
    left: -28,
    right: 28,
    top: 22,
    bottom: -22,
    near: 4,
    far: 72,
  });
  Object.assign(sun.shadow, { bias: -0.0005, normalBias: 0.02 });
  const hemi = new THREE.HemisphereLight("#d2e3f8", "#332618", 0.85);
  const rim = new THREE.DirectionalLight("#f2ba6b", 0.7);
  rim.position.set(centerX + 18, 16, centerZ - 20);
  rim.target.position.set(centerX, 0, centerZ);
  const slab = new THREE.Mesh(
    new THREE.BoxGeometry(width + 2.4, 0.9, height + 2.4),
    new THREE.MeshStandardMaterial({
      color: "#1d1712",
      roughness: 0.82,
      metalness: 0.08,
    }),
  );
  slab.position.set(centerX, -0.48, centerZ);
  slab.receiveShadow = true;
  const rimFrame = new THREE.Mesh(
    new THREE.BoxGeometry(width + 0.36, 0.14, height + 0.36),
    new THREE.MeshStandardMaterial({
      color: "#6d5529",
      roughness: 0.45,
      metalness: 0.62,
    }),
  );
  rimFrame.position.set(centerX, -0.08, centerZ);

  const boardSurfaceGroup = new THREE.Group();
  const tileMeshes = new Map<string, THREE.Mesh>();
  const tileW = width / BOARD_TILE_COLS;
  const tileH = height / BOARD_TILE_ROWS;
  const tileGeo = new THREE.PlaneGeometry(tileW, tileH);
  tileGeo.rotateX(-Math.PI / 2);
  for (let tr = 0; tr < BOARD_TILE_ROWS; tr += 1) {
    for (let tc = 0; tc < BOARD_TILE_COLS; tc += 1) {
      const tileMesh = new THREE.Mesh(
        tileGeo,
        new THREE.MeshStandardMaterial({
          color: "#f2eee6",
          roughness: 0.9,
          metalness: 0.02,
        }),
      );
      tileMesh.position.set(
        centerX - width / 2 + (tc + 0.5) * tileW,
        0.002,
        centerZ - height / 2 + (tr + 0.5) * tileH,
      );
      Object.assign(tileMesh, { receiveShadow: true, visible: false });
      tileMeshes.set(`tile_${String(tc)}_${String(tr)}`, tileMesh);
      boardSurfaceGroup.add(tileMesh);
    }
  }

  const fallbackGeo = new THREE.PlaneGeometry(width, height);
  fallbackGeo.rotateX(-Math.PI / 2);
  const fallbackBoardMesh = new THREE.Mesh(
    fallbackGeo,
    new THREE.MeshStandardMaterial({
      color: "#f2eee6",
      roughness: 0.9,
      metalness: 0.02,
    }),
  );
  fallbackBoardMesh.position.set(centerX, 0.002, centerZ);
  Object.assign(fallbackBoardMesh, { receiveShadow: true, visible: false });
  scene.add(
    sun,
    sun.target,
    hemi,
    rim,
    rim.target,
    slab,
    rimFrame,
    boardSurfaceGroup,
    fallbackBoardMesh,
  );
  return { boardSurfaceGroup, tileMeshes, fallbackBoardMesh };
}

export function disposeObjectSubtree(root: THREE.Object3D): void {
  root.traverse((child) => {
    if (!(child instanceof THREE.Mesh)) return;
    if (child instanceof THREE.InstancedMesh) child.dispose();
    const geo: unknown = child.geometry;
    if (geo instanceof THREE.BufferGeometry) geo.dispose();
    const rawMat: unknown = child.material;
    for (const m of Array.isArray(rawMat) ? rawMat : [rawMat])
      if (m instanceof THREE.Material) m.dispose();
  });
}

export function clearGroup(group: THREE.Group): void {
  while (group.children.length > 0) {
    const child = group.children[0];
    if (child === undefined) break;
    group.remove(child);
    disposeObjectSubtree(child);
  }
}

export function applyBoardTextureToMesh(
  mesh: THREE.Mesh,
  tex: THREE.Texture,
  anisotropy: number,
): void {
  tex.colorSpace = THREE.SRGBColorSpace;
  tex.anisotropy = anisotropy;
  tex.wrapS = THREE.ClampToEdgeWrapping;
  tex.wrapT = THREE.ClampToEdgeWrapping;
  tex.minFilter = THREE.LinearMipmapLinearFilter;
  tex.magFilter = THREE.LinearFilter;
  tex.needsUpdate = true;
  if (mesh.material instanceof THREE.MeshStandardMaterial) {
    mesh.material.map = tex;
    mesh.material.color.set("#f2eee6");
    mesh.material.roughness = 0.9;
    mesh.material.needsUpdate = true;
  }
  mesh.visible = true;
}

export function createBoardCameraController(params: {
  readonly camera: THREE.PerspectiveCamera;
  readonly domElement: HTMLElement;
}): BoardCameraController {
  const { camera, domElement } = params;
  const controls = new MapControls(camera, domElement);
  controls.enableDamping = true;
  controls.dampingFactor = 0.085;
  controls.screenSpacePanning = false;
  controls.minDistance = MIN_DISTANCE;
  controls.maxDistance = MAX_DISTANCE;
  controls.minPolarAngle = TOP_POLAR_ANGLE;
  controls.maxPolarAngle = Math.PI * 0.44;
  controls.zoomSpeed = 1.05;
  controls.panSpeed = 0.95;
  controls.rotateSpeed = 0.72;

  let activeTween: CameraTween | null = null;
  const handleControlStart = (): void => {
    activeTween = null;
  };
  controls.addEventListener("start", handleControlStart);

  const schedulePose = (pose: {
    readonly endPos: THREE.Vector3;
    readonly endTarget: THREE.Vector3;
    readonly immediate: boolean;
  }): void => {
    clampTarget(pose.endTarget);
    if (pose.immediate) {
      activeTween = null;
      camera.position.copy(pose.endPos);
      controls.target.copy(pose.endTarget);
      controls.update();
      return;
    }
    activeTween = {
      startPos: camera.position.clone(),
      endPos: pose.endPos,
      startTarget: controls.target.clone(),
      endTarget: pose.endTarget,
      durationSec: 0.42,
      elapsedSec: 0,
    };
  };

  const applyPreset: BoardCameraController["applyPreset"] = ({
    preset,
    aspect,
    immediate = false,
  }) => {
    const polarAngle =
      preset === "fit"
        ? controls.getPolarAngle()
        : preset === "top"
          ? TOP_POLAR_ANGLE
          : CIV_POLAR_ANGLE;
    const endTarget = new THREE.Vector3(
      PLAYABLE_BOARD_METRICS.centerX,
      0,
      PLAYABLE_BOARD_METRICS.centerZ,
    );
    const fitDistance = computeFitDistance({
      fovDeg: camera.fov,
      aspect,
      polarAngle,
    });
    const distance =
      preset === "civ"
        ? THREE.MathUtils.clamp(fitDistance * 0.86, MIN_DISTANCE, MAX_DISTANCE)
        : fitDistance;
    schedulePose({
      endPos: positionFromSpherical({
        target: endTarget,
        distance,
        polarAngle,
        azimuthAngle: 0,
      }),
      endTarget,
      immediate,
    });
  };

  const zoomBy = (factor: number): void => {
    const offset = camera.position.clone().sub(controls.target);
    offset.setLength(
      THREE.MathUtils.clamp(
        Math.max(offset.length(), 0.01) * factor,
        MIN_DISTANCE,
        MAX_DISTANCE,
      ),
    );
    schedulePose({
      endPos: controls.target.clone().add(offset),
      endTarget: controls.target.clone(),
      immediate: false,
    });
  };

  const update = (deltaSec: number): void => {
    if (activeTween !== null) {
      activeTween.elapsedSec += Math.max(deltaSec, 0);
      const rawT = Math.min(
        1,
        activeTween.elapsedSec / activeTween.durationSec,
      );
      const inv = 1 - rawT;
      const t = 1 - inv * inv * inv;
      camera.position.lerpVectors(activeTween.startPos, activeTween.endPos, t);
      controls.target.lerpVectors(
        activeTween.startTarget,
        activeTween.endTarget,
        t,
      );
      if (rawT >= 1) activeTween = null;
    }
    controls.update();
    const prevX = controls.target.x;
    const prevZ = controls.target.z;
    clampTarget(controls.target);
    camera.position.x += controls.target.x - prevX;
    camera.position.z += controls.target.z - prevZ;
  };

  const dispose = (): void => {
    controls.removeEventListener("start", handleControlStart);
    controls.dispose();
  };

  const focusArea: BoardCameraController["focusArea"] = (area) => {
    const target = new THREE.Vector3(
      area.x * WORLD_SCALE,
      0,
      area.y * WORLD_SCALE,
    );
    const halfTan = Math.tan(THREE.MathUtils.degToRad(camera.fov / 2));
    const distance = THREE.MathUtils.clamp(
      Math.max(
        (area.width * WORLD_SCALE) / (2 * halfTan * camera.aspect),
        (area.height * WORLD_SCALE) / (1.5 * halfTan),
      ),
      MIN_DISTANCE,
      MAX_DISTANCE,
    );
    const azimuth = controls.getAzimuthalAngle();
    const shift =
      (frameClearance(domElement) * 2 * distance * halfTan) /
      Math.max(1, domElement.clientHeight);
    target.x -= Math.cos(azimuth) * shift;
    target.z += Math.sin(azimuth) * shift;
    clampTarget(target);
    schedulePose({
      endTarget: target,
      endPos: positionFromSpherical({
        target,
        distance,
        polarAngle: controls.getPolarAngle(),
        azimuthAngle: azimuth,
      }),
      immediate: true,
    });
  };
  return { controls, applyPreset, zoomBy, focusArea, update, dispose };
}
