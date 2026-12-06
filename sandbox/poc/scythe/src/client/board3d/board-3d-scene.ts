import * as THREE from "three";
import type { BoardPicker } from "#client/app/board-interaction.ts";
import {
  previewMoves,
  reachableForDraft,
  movementSegments,
} from "#client/board/board-decisions.ts";
import {
  LOWER_CHIP_Y,
  ENCOUNTER_DIAMETER,
  type BoardInk,
} from "#client/board/board-print.ts";
import { createPrintedSurface } from "#client/board3d/printed-surface.ts";
import {
  updateBoardOutline,
  visibleHex,
} from "#client/board3d/board-footprint.ts";
import {
  boardFootprint,
  destinationColor,
} from "#client/board/board-footprint.ts";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import {
  HEX_WORLD_R,
  addHexRing,
  applyBoardTextureToMesh,
  clearGroup,
  createHexGridGroup,
  createPointyHexShape,
  createProceduralBoardGroup,
  createTabletopLightsAndSlab,
  disposeObjectSubtree,
  hexToWorldXZ,
} from "#client/board3d/board-3d-camera.ts";
import { createBoardChips } from "#client/board3d/board-chips.ts";
import { createModelAssetLibrary } from "#client/board3d/board-3d-models.ts";
import { createResourcePiles } from "#client/board3d/resource-piles.ts";
import type { AssetManifest } from "#shared/contract.ts";
import { mountPaintedHomeMasks } from "#client/board3d/home-masks.ts";
import { BOARD_HEXES } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getHexController,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  HexId,
  UnitEntity,
} from "#engine/types/state.ts";

export type Board3DSyncInput = {
  readonly state: ViewerGameState;
  readonly print: BoardInk;
  readonly models: AssetManifest["models"];
  readonly activeSeat: number;
  readonly selectedHexId: HexId | null;
  readonly hoveredHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly moving: boolean;
  readonly picker: BoardPicker | null;
  readonly showHexGrid: boolean;
  readonly mode: "steam" | "procedural";
  readonly getAssetUrl: (
    key: string,
    quality?: "standard" | "high",
  ) => string | null;
};

export type PickHitResult =
  | {
      readonly kind: "unit";
      readonly unitId: string;
      readonly ownerSeat: number;
      readonly hexId: HexId;
    }
  | { readonly kind: "hex"; readonly hexId: HexId };

export type ProjectedHexMarker = {
  readonly hexId: HexId;
  readonly screenX: number;
  readonly screenY: number;
  readonly visible: boolean;
};

export type Board3DSceneController = {
  readonly scene: THREE.Scene;
  readonly sync: (input: Board3DSyncInput) => void;
  readonly tick: (elapsedSec: number, deltaSec: number) => void;
  readonly pickAtNdc: (params: {
    readonly ndcX: number;
    readonly ndcY: number;
    readonly territoryFirst: boolean;
    readonly camera: THREE.Camera;
  }) => PickHitResult | null;
  readonly getProjectedHexMarkers: (params: {
    readonly camera: THREE.Camera;
    readonly width: number;
    readonly height: number;
  }) => readonly ProjectedHexMarker[];
  readonly markerRadius: (camera: THREE.Camera, width: number) => number;
  readonly dispose: () => void;
};

type UnitVisualEntry = {
  readonly id: string;
  readonly ownerSeat: number;
  prototype: THREE.Group;
  readonly group: THREE.Group;
  readonly currentPos: THREE.Vector3;
  readonly startPos: THREE.Vector3;
  readonly targetPos: THREE.Vector3;
  hexId: HexId;
  moveProgress: number;
};

function computeUnitSlotOffset(
  unit: UnitEntity,
  unitsOnHex: readonly UnitEntity[],
): { readonly dx: number; readonly dz: number } {
  const hasMech = unitsOnHex.some((other) => other.kind === "mech");
  if (unit.kind === "character") return { dx: hasMech ? -0.44 : 0, dz: 0.28 };
  if (unit.kind === "mech") {
    const mechs = unitsOnHex.filter((u) => u.kind === "mech");
    const idx = mechs.findIndex((u) => u.id === unit.id);
    return {
      dx: mechs.length === 1 ? 0.17 : (idx - (mechs.length - 1) / 2) * 0.61,
      dz: 0.04,
    };
  }
  const workers = unitsOnHex.filter((u) => u.kind === "worker");
  const idx = workers.findIndex((u) => u.id === unit.id);
  const col = idx % 4;
  const row = Math.floor(idx / 4);
  const rowCount = Math.min(4, Math.max(workers.length, 1) - row * 4);
  const left = hasMech ? -0.48 : -0.18;
  return {
    dx: left + (col - (rowCount - 1) / 2) * 0.34,
    dz: -0.04 - row * 0.3,
  };
}

function addUnitHalo(
  group: THREE.Group,
  pos: THREE.Vector3,
  radii: readonly [number, number],
  color: string,
): THREE.Mesh {
  const halo = new THREE.Mesh(
    new THREE.RingGeometry(radii[0], radii[1], 24),
    new THREE.MeshBasicMaterial({
      color,
      side: THREE.DoubleSide,
      transparent: true,
      opacity: 0.9,
      depthWrite: false,
    }),
  );
  halo.rotation.x = -Math.PI / 2;
  halo.position.set(pos.x, 0.036, pos.z);
  group.add(halo);
  return halo;
}

function syncTerritoryBorders(
  territoryGroup: THREE.Group,
  boardState: CanonicalGameState,
): void {
  clearGroup(territoryGroup);
  for (const hex of BOARD_HEXES) {
    const seat = getHexController(boardState, hex.id);
    const owner = seat === null ? undefined : boardState.players[seat];
    if (owner === undefined) continue;
    addHexRing(
      territoryGroup,
      hex.id,
      [HEX_WORLD_R * 0.85, HEX_WORLD_R * 0.93],
      {
        color: FACTIONS[owner.faction].colorHex,
        opacity: 0.75,
        y: 0.015,
      },
    );
  }
}

function syncReachableHighlights(
  highlightGroup: THREE.Group,
  reachable: ReturnType<typeof reachableForDraft>,
): void {
  for (const dest of reachable.values()) {
    const color = destinationColor(dest);
    addHexRing(highlightGroup, dest.hexId, [0, HEX_WORLD_R * 0.9], {
      color,
      opacity: 0.22,
      y: 0.018,
    });
    addHexRing(
      highlightGroup,
      dest.hexId,
      [HEX_WORLD_R * 0.78, HEX_WORLD_R * 0.91],
      { color, opacity: 0.88, y: 0.022 },
    );
  }
}

function syncBoardPickHighlights(
  highlightGroup: THREE.Group,
  input: Board3DSyncInput,
): void {
  const picker = input.picker;
  if (!picker) return;
  for (const hexId of new Set([
    ...picker.eligibleHexIds,
    ...(picker.selectedHexIds ?? []),
  ])) {
    const picked = picker.selectedHexIds?.includes(hexId) ?? false;
    addHexRing(
      highlightGroup,
      hexId,
      [HEX_WORLD_R * (picked ? 0.68 : 0.78), HEX_WORLD_R * 0.93],
      {
        color: picked ? "#fde047" : "#f39c12",
        opacity: picked ? 0.95 : 0.72,
        y: picked ? 0.032 : 0.024,
      },
    );
  }
}

function syncActiveUnitHalos(params: {
  readonly activeHaloGroup: THREE.Group;
  readonly activeUnitHalos: THREE.Mesh[];
  readonly input: Board3DSyncInput;
  readonly unitVisuals: Map<string, UnitVisualEntry>;
}): void {
  clearGroup(params.activeHaloGroup);
  params.activeUnitHalos.length = 0;
  if (!params.input.moving) return;
  for (const entry of params.unitVisuals.values()) {
    if (
      entry.ownerSeat !== params.input.activeSeat ||
      params.input.pendingMoveSteps.some(
        (step) =>
          step.unitId === entry.id || step.carriedWorkerIds.includes(entry.id),
      )
    )
      continue;
    params.activeUnitHalos.push(
      addUnitHalo(
        params.activeHaloGroup,
        entry.targetPos,
        [0.34, 0.45],
        "#60d5ff",
      ),
    );
  }
}

function syncSelectionHighlights(params: {
  readonly highlightGroup: THREE.Group;
  readonly activeHaloGroup: THREE.Group;
  readonly activeUnitHalos: THREE.Mesh[];
  readonly boardState: CanonicalGameState;
  readonly input: Board3DSyncInput;
  readonly unitVisuals: Map<string, UnitVisualEntry>;
}): void {
  const { highlightGroup, boardState, input, unitVisuals } = params;
  syncActiveUnitHalos(params);
  for (const hexId of input.state.turn.pendingCombats)
    addHexRing(
      highlightGroup,
      hexId,
      [HEX_WORLD_R * 0.76, HEX_WORLD_R * 0.92],
      { color: "#f97316", opacity: 0.88, y: 0.026 },
    );
  if (input.state.turn.activeCombat !== null)
    addHexRing(
      highlightGroup,
      input.state.turn.activeCombat.hexId,
      [HEX_WORLD_R * 0.72, HEX_WORLD_R * 0.94],
      { color: "#ff4438", opacity: 0.95, y: 0.03 },
    );
  if (input.selectedHexId !== null)
    addHexRing(
      highlightGroup,
      input.selectedHexId,
      [HEX_WORLD_R * 0.82, HEX_WORLD_R * 0.95],
      { color: "#f4c45c", opacity: 0.95, y: 0.028 },
    );
  if (input.hoveredHexId !== null)
    addHexRing(
      highlightGroup,
      input.hoveredHexId,
      [HEX_WORLD_R * 0.87, HEX_WORLD_R * 0.97],
      { color: "#fbf8f1", opacity: 0.72, y: 0.034 },
    );
  const selUnit =
    input.selectedUnitId === null
      ? undefined
      : boardState.units[input.selectedUnitId];
  const selEntry =
    selUnit === undefined || selUnit.location === null
      ? undefined
      : unitVisuals.get(selUnit.id);
  if (selEntry !== undefined)
    addUnitHalo(highlightGroup, selEntry.targetPos, [0.42, 0.52], "#38bdf8");
  for (const carriedId of input.pendingCarriedWorkerIds) {
    const entry = unitVisuals.get(carriedId);
    if (entry !== undefined)
      addUnitHalo(highlightGroup, entry.targetPos, [0.24, 0.32], "#fbbf24");
  }
}

function populateStaticTokens(
  group: THREE.Group,
  boardState: CanonicalGameState,
  chips: ReturnType<typeof createBoardChips>,
  print: BoardInk,
): void {
  clearGroup(group);
  for (const hex of BOARD_HEXES) {
    const center = hexToWorldXZ(hex.id);
    const structure = getStructureOnHex(boardState, hex.id);
    if (structure !== null) {
      const owner = boardState.players[structure.ownerSeat];
      if (!owner) throw new Error(`Missing faction for ${structure.id}`);
      const chip = chips.create(
        print.pieceFace(structure.kind, owner.faction),
        0.29,
      );
      chip.position.set(center.x + HEX_WORLD_R * 0.46, 0.012, center.z - 0.23);
      group.add(chip);
    }
    const hasEncounter = boardState.encounterTokens.includes(hex.id);
    if (hasEncounter) {
      const chip = chips.create(
        print.encounter,
        (HEX_WORLD_R * ENCOUNTER_DIAMETER) / 2,
      );
      chip.position.set(center.x, 0.012, center.z + HEX_WORLD_R * LOWER_CHIP_Y);
      group.add(chip);
    }
  }
}

function populateMoveArcs(
  arcGroup: THREE.Group,
  state: ViewerGameState,
  steps: readonly MoveStepInput[],
): void {
  clearGroup(arcGroup);
  const arcMat = new THREE.MeshStandardMaterial({
    color: "#f4c45c",
    emissive: "#d97706",
    emissiveIntensity: 0.65,
    roughness: 0.3,
    metalness: 0.4,
  });
  for (const segment of movementSegments(state, steps)) {
    const from = hexToWorldXZ(segment.from);
    const to = hexToWorldXZ(segment.to);
    const p0 = new THREE.Vector3(from.x, 0.25, from.z);
    const p2 = new THREE.Vector3(to.x, 0.22, to.z);
    const mid = p0.clone().lerp(p2, 0.5);
    mid.y = 1.45 + p0.distanceTo(p2) * 0.14;
    const curve = new THREE.QuadraticBezierCurve3(p0, mid, p2);
    arcGroup.add(
      new THREE.Mesh(
        new THREE.TubeGeometry(curve, 22, 0.055, 8, false),
        arcMat.clone(),
      ),
    );
    const head = new THREE.Mesh(
      new THREE.ConeGeometry(0.14, 0.34, 12),
      arcMat.clone(),
    );
    head.position.copy(curve.getPoint(0.92));
    head.quaternion.setFromUnitVectors(
      new THREE.Vector3(0, 1, 0),
      curve.getTangent(0.92).normalize(),
    );
    arcGroup.add(head);
  }
  arcMat.dispose();
}

function syncSingleUnitEntry(ctx: {
  readonly unit: UnitEntity;
  readonly location: HexId;
  readonly destVec: THREE.Vector3;
  readonly prototype: THREE.Group;
  readonly unitGroup: THREE.Group;
  readonly unitVisuals: Map<string, UnitVisualEntry>;
  readonly hitMap: WeakMap<THREE.Object3D, PickHitResult>;
}): void {
  const existing = ctx.unitVisuals.get(ctx.unit.id);
  if (existing === undefined) {
    const piece = new THREE.Group();
    piece.add(ctx.prototype.clone());
    const startVec = ctx.destVec.clone();
    piece.position.copy(startVec);
    ctx.hitMap.set(piece, {
      kind: "unit",
      unitId: ctx.unit.id,
      ownerSeat: ctx.unit.ownerSeat,
      hexId: ctx.location,
    });
    ctx.unitGroup.add(piece);
    ctx.unitVisuals.set(ctx.unit.id, {
      id: ctx.unit.id,
      ownerSeat: ctx.unit.ownerSeat,
      prototype: ctx.prototype,
      group: piece,
      currentPos: startVec,
      startPos: startVec.clone(),
      targetPos: ctx.destVec,
      hexId: ctx.location,
      moveProgress: 1,
    });
    return;
  }
  if (existing.prototype !== ctx.prototype) {
    existing.group.clear();
    existing.group.add(ctx.prototype.clone());
    existing.prototype = ctx.prototype;
  }
  if (existing.hexId !== ctx.location) {
    existing.startPos.copy(existing.currentPos);
    existing.targetPos.copy(ctx.destVec);
    existing.hexId = ctx.location;
    existing.moveProgress = 0;
    ctx.hitMap.set(existing.group, {
      kind: "unit",
      unitId: ctx.unit.id,
      ownerSeat: ctx.unit.ownerSeat,
      hexId: ctx.location,
    });
  } else if (existing.moveProgress >= 1) {
    existing.targetPos.copy(ctx.destVec);
    existing.currentPos.lerp(ctx.destVec, 0.35);
    existing.group.position.copy(existing.currentPos);
  }
}

export function createBoard3DScene(params: {
  readonly renderer: THREE.WebGLRenderer;
  readonly onAssetUpdated: () => void;
  readonly onModelError: (message: string) => void;
}): Board3DSceneController {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#14120f");
  scene.fog = new THREE.FogExp2("#14120f", 0.003);
  const { boardSurfaceGroup, tileMeshes, fallbackBoardMesh } =
    createTabletopLightsAndSlab(scene);
  const proceduralGroup = createProceduralBoardGroup();
  const hexGridGroup = createHexGridGroup();
  const ink = createPrintedSurface(
    params.renderer.capabilities.getMaxAnisotropy(),
  );
  scene.add(ink.mesh);
  const perimeter = new THREE.Group();
  let footprintKey = "";
  const territoryGroup = new THREE.Group();
  const hexPickGroup = new THREE.Group();
  const highlightGroup = new THREE.Group();
  const activeHaloGroup = new THREE.Group();
  const staticTokenGroup = new THREE.Group();
  const unitGroup = new THREE.Group();
  const miniatures = createModelAssetLibrary(
    params.onAssetUpdated,
    params.onModelError,
  );
  const resources = createResourcePiles();
  scene.add(resources.group);
  const arcGroup = new THREE.Group();
  scene.add(
    perimeter,
    proceduralGroup,
    hexGridGroup,
    territoryGroup,
    hexPickGroup,
    highlightGroup,
    activeHaloGroup,
    staticTokenGroup,
    unitGroup,
    arcGroup,
  );

  const hitMap = new WeakMap<THREE.Object3D, PickHitResult>();
  const pickGeo = new THREE.ShapeGeometry(
    createPointyHexShape(HEX_WORLD_R * 0.98),
  );
  pickGeo.rotateX(-Math.PI / 2);
  const pickMat = new THREE.MeshBasicMaterial({ visible: false });
  const hexCenterVecs = BOARD_HEXES.map((hex) => {
    const pos = hexToWorldXZ(hex.id);
    const pickMesh = new THREE.Mesh(pickGeo, pickMat);
    pickMesh.position.set(pos.x, 0.01, pos.z);
    hitMap.set(pickMesh, { kind: "hex", hexId: hex.id });
    hexPickGroup.add(pickMesh);
    return {
      hexId: hex.id,
      pickMesh,
      worldPos: new THREE.Vector3(pos.x, 0.05, pos.z),
    };
  });

  const chips = createBoardChips(
    params.renderer.capabilities.getMaxAnisotropy(),
  );
  const texLoader = new THREE.TextureLoader();
  let loadedFallbackUrl: string | null = null;
  let fallbackTex: THREE.Texture | null = null;
  const loadedTileUrls = new Map<string, string>();
  const tileTextures = new Map<string, THREE.Texture>();
  const unitVisuals = new Map<string, UnitVisualEntry>();
  const activeUnitHalos: THREE.Mesh[] = [];
  const raycaster = new THREE.Raycaster();
  const projVec = new THREE.Vector3();
  const reducedMotion = globalThis.matchMedia(
    "(prefers-reduced-motion: reduce)",
  );
  let disposed = false;
  const masks = new Map<string, THREE.Mesh[]>();
  let activeFactions: readonly string[] = [];
  const syncMasks = () => {
    for (const [f, meshes] of masks)
      for (const mesh of meshes) mesh.visible = !activeFactions.includes(f);
  };

  const ensureTiledBoard = (input: Board3DSyncInput): void => {
    boardSurfaceGroup.visible = true;
    fallbackBoardMesh.visible = false;
    const maxAniso = params.renderer.capabilities.getMaxAnisotropy();
    for (let tr = 0; tr < 2; tr += 1) {
      for (let tc = 0; tc < 4; tc += 1) {
        const key = `tile_${String(tc)}_${String(tr)}`;
        const url = input.getAssetUrl(
          `board/map_tile_${String(tc)}_${String(tr)}`,
          params.renderer.capabilities.maxTextureSize < 4096 ||
            params.renderer.domElement.clientWidth < 600
            ? "standard"
            : "high",
        );
        const mesh = tileMeshes.get(key);
        if (
          url === null ||
          mesh === undefined ||
          loadedTileUrls.get(key) === url
        )
          continue;
        loadedTileUrls.set(key, url);
        texLoader.load(url, (tex) => {
          if (disposed || loadedTileUrls.get(key) !== url) {
            tex.dispose();
            return;
          }
          tileTextures.get(key)?.dispose();
          tileTextures.set(key, tex);
          applyBoardTextureToMesh(mesh, tex, maxAniso);
          mountPaintedHomeMasks(mesh, tex, { col: tc, row: tr }, masks);
          syncMasks();
          proceduralGroup.visible = ![...tileMeshes.values()].every(
            (m) => m.visible,
          );
          params.onAssetUpdated();
        });
      }
    }
    proceduralGroup.visible = ![...tileMeshes.values()].every((m) => m.visible);
  };

  const ensureBoardTexture = (input: Board3DSyncInput): void => {
    if (input.mode !== "steam") {
      boardSurfaceGroup.visible = false;
      fallbackBoardMesh.visible = false;
      proceduralGroup.visible = true;
      return;
    }
    if (input.getAssetUrl("board/map_tile_0_0") !== null) {
      ensureTiledBoard(input);
      return;
    }
    boardSurfaceGroup.visible = false;
    const prefer4k = params.renderer.capabilities.maxTextureSize < 8192;
    const url =
      input.getAssetUrl(
        prefer4k ? "board/map_stitched_4k" : "board/map_stitched",
        params.renderer.capabilities.maxTextureSize < 4096
          ? "standard"
          : "high",
      ) ??
      input.getAssetUrl(
        prefer4k ? "board/map_stitched" : "board/map_stitched_4k",
      );
    if (url === null) {
      fallbackBoardMesh.visible = false;
      proceduralGroup.visible = true;
      return;
    }
    if (url === loadedFallbackUrl) {
      proceduralGroup.visible = !fallbackBoardMesh.visible;
      return;
    }
    loadedFallbackUrl = url;
    const maxAniso = params.renderer.capabilities.getMaxAnisotropy();
    texLoader.load(url, (tex) => {
      if (disposed || loadedFallbackUrl !== url) {
        tex.dispose();
        return;
      }
      fallbackTex?.dispose();
      fallbackTex = tex;
      applyBoardTextureToMesh(fallbackBoardMesh, tex, maxAniso);
      mountPaintedHomeMasks(fallbackBoardMesh, tex, "stitched", masks);
      syncMasks();
      proceduralGroup.visible = false;
      params.onAssetUpdated();
    });
  };

  const sync: Board3DSceneController["sync"] = (input) => {
    activeFactions = input.state.players.map((p) => p.faction);
    syncMasks();
    hexGridGroup.visible = input.showHexGrid;
    ink.sync(input.print.surface);
    ensureBoardTexture(input);
    const boardState =
      input.moving && input.pendingMoveSteps.length > 0
        ? previewMoves(input).board
        : toBoardStateForMovement(input.state);
    const reachable = reachableForDraft(input);
    const visible = boardFootprint(boardState, reachable);
    const key = [...activeFactions, ...visible].join(",");
    if (key !== footprintKey) {
      footprintKey = key;
      updateBoardOutline(
        {
          perimeter,
          grid: hexGridGroup,
          ground: proceduralGroup,
          markers: hexCenterVecs,
        },
        activeFactions,
        visible,
      );
    }
    populateStaticTokens(staticTokenGroup, boardState, chips, input.print);
    resources.sync(boardState, input.models, miniatures);
    const activeIds = new Set<string>();
    const byHex = new Map<HexId, readonly UnitEntity[]>(
      BOARD_HEXES.map((h) => [h.id, getUnitsOnHex(boardState, h.id)]),
    );
    for (const unit of Object.values(boardState.units)) {
      const owner = boardState.players[unit.ownerSeat];
      if (owner === undefined || unit.location === null) continue;
      activeIds.add(unit.id);
      const center = hexToWorldXZ(unit.location);
      const slot = computeUnitSlotOffset(unit, byHex.get(unit.location) ?? []);
      syncSingleUnitEntry({
        unit,
        location: unit.location,
        destVec: new THREE.Vector3(
          center.x + slot.dx,
          0.006,
          center.z + slot.dz,
        ),
        prototype: miniatures.prototype(
          { kind: unit.kind, faction: owner.faction },
          input.models,
        ),
        unitGroup,
        unitVisuals,
        hitMap,
      });
    }
    for (const [id, entry] of unitVisuals.entries()) {
      if (activeIds.has(id)) continue;
      unitGroup.remove(entry.group);
      unitVisuals.delete(id);
    }
    syncTerritoryBorders(territoryGroup, boardState);
    clearGroup(highlightGroup);
    syncReachableHighlights(highlightGroup, reachable);
    syncBoardPickHighlights(highlightGroup, input);
    syncSelectionHighlights({
      highlightGroup,
      activeHaloGroup,
      activeUnitHalos,
      boardState,
      input: {
        ...input,
        selectedHexId: visibleHex(input.selectedHexId, visible),
        hoveredHexId: visibleHex(input.hoveredHexId, visible),
      },
      unitVisuals,
    });
    populateMoveArcs(arcGroup, input.state, input.pendingMoveSteps);
  };

  const tick: Board3DSceneController["tick"] = (elapsedSec, deltaSec) => {
    for (const entry of unitVisuals.values()) {
      if (entry.moveProgress < 1) {
        entry.moveProgress = Math.min(
          1,
          reducedMotion.matches
            ? 1
            : entry.moveProgress + Math.max(deltaSec, 0) / 0.45,
        );
        const t = entry.moveProgress;
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        entry.currentPos.lerpVectors(entry.startPos, entry.targetPos, eased);
        entry.group.position.set(
          entry.currentPos.x,
          entry.currentPos.y + Math.sin(t * Math.PI) * 0.65,
          entry.currentPos.z,
        );
      } else {
        entry.group.position.copy(entry.currentPos);
      }
    }
    const pulse = reducedMotion.matches
      ? 1
      : 0.5 + 0.5 * Math.sin(elapsedSec * 4.2);
    const haloScale = 0.92 + pulse * 0.16;
    for (const halo of activeUnitHalos) {
      halo.scale.set(haloScale, haloScale, 1);
      if (halo.material instanceof THREE.MeshBasicMaterial)
        halo.material.opacity = 0.34 + pulse * 0.52;
    }
  };

  const pickAtNdc: Board3DSceneController["pickAtNdc"] = ({
    ndcX,
    ndcY,
    camera,
    territoryFirst,
  }) => {
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
    if (territoryFirst) {
      const tile = raycaster.intersectObjects(hexPickGroup.children, false)[0];
      if (tile !== undefined) return hitMap.get(tile.object) ?? null;
    }
    for (const hit of raycaster.intersectObjects(unitGroup.children, true)) {
      let cur: THREE.Object3D | null = hit.object;
      while (cur !== null) {
        const found = hitMap.get(cur);
        if (found !== undefined) return found;
        cur = cur.parent;
      }
    }
    for (const hit of raycaster.intersectObjects(
      hexPickGroup.children,
      false,
    )) {
      const found = hitMap.get(hit.object);
      if (found !== undefined) return found;
    }
    return null;
  };

  const getProjectedHexMarkers: Board3DSceneController["getProjectedHexMarkers"] =
    ({ camera, width, height }) => {
      const out: ProjectedHexMarker[] = [];
      for (const item of hexCenterVecs) {
        if (!item.pickMesh.layers.test(raycaster.layers)) continue;
        projVec.copy(item.worldPos).project(camera);
        const screenX = (projVec.x * 0.5 + 0.5) * width;
        const screenY = (-projVec.y * 0.5 + 0.5) * height;
        const visible =
          projVec.z >= -1 &&
          projVec.z <= 1 &&
          screenX >= -64 &&
          screenX <= width + 64 &&
          screenY >= -64 &&
          screenY <= height + 64;
        out.push({ hexId: item.hexId, screenX, screenY, visible });
      }
      return out;
    };

  const dispose = (): void => {
    disposed = true;
    fallbackTex?.dispose();
    for (const list of masks.values())
      for (const mesh of list) {
        if (mesh.material instanceof THREE.MeshStandardMaterial)
          mesh.material.map?.dispose();
      }
    masks.clear();
    for (const tex of tileTextures.values()) tex.dispose();
    tileTextures.clear();
    clearGroup(boardSurfaceGroup);
    disposeObjectSubtree(fallbackBoardMesh);
    for (const g of [
      perimeter,
      proceduralGroup,
      hexGridGroup,
      territoryGroup,
      hexPickGroup,
      highlightGroup,
      activeHaloGroup,
      staticTokenGroup,
      arcGroup,
    ])
      clearGroup(g);
    unitGroup.clear();
    resources.group.clear();
    unitVisuals.clear();
    miniatures.dispose();
    ink.dispose();
    chips.dispose();
  };

  const markerRadius = (camera: THREE.Camera, width: number): number => {
    const a = new THREE.Vector3(14, 0, 11).project(camera);
    const b = new THREE.Vector3(14 + HEX_WORLD_R, 0, 11).project(camera);
    return Math.max(12, Math.min(100, (Math.abs(b.x - a.x) * width) / 2));
  };
  return {
    scene,
    sync,
    tick,
    pickAtNdc,
    getProjectedHexMarkers,
    markerRadius,
    dispose,
  };
}
