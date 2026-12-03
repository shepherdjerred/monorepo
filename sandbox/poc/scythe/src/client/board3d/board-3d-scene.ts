import * as THREE from "three";
import type { BoardPickMode } from "#client/app/ui-store.ts";
import {
  computeMoveContext,
  toBoardStateForMovement,
} from "#client/board/board-renderer.ts";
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
import {
  createModelAssetLibrary,
  type ModelAssetLibrary,
} from "#client/board3d/board-3d-models.ts";
import { BOARD_HEXES, getHexDef } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import {
  getHexController,
  getPlayerWorkerHexIds,
  getResourcesOnHex,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import { computeReachableHexes } from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  HexId,
  UnitEntity,
} from "#engine/types/state.ts";

export type Board3DSyncInput = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly selectedHexId: HexId | null;
  readonly hoveredHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly isMoveModeActive: boolean;
  readonly boardPickMode: BoardPickMode | null;
  readonly boardPickedHexIds: readonly HexId[];
  readonly showHexGrid: boolean;
  readonly mode: "steam" | "procedural";
  readonly has3dModels: boolean;
  readonly getAssetUrl: (key: string) => string | null;
  readonly getModelUrl: (key: string) => string | null;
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
    readonly camera: THREE.Camera;
  }) => PickHitResult | null;
  readonly getProjectedHexMarkers: (params: {
    readonly camera: THREE.Camera;
    readonly width: number;
    readonly height: number;
  }) => readonly ProjectedHexMarker[];
  readonly dispose: () => void;
};

type UnitVisualEntry = {
  readonly id: string;
  readonly ownerSeat: number;
  readonly modelKey: string;
  readonly group: THREE.Group;
  readonly currentPos: THREE.Vector3;
  readonly startPos: THREE.Vector3;
  readonly targetPos: THREE.Vector3;
  hexId: HexId;
  moveProgress: number;
  currentYaw: number;
  targetYaw: number;
  hadModel: boolean;
};

export function computeBoardPickEligibleHexes(params: {
  readonly boardState: CanonicalGameState;
  readonly activeSeat: number;
  readonly mode: BoardPickMode;
}): ReadonlySet<HexId> {
  const workerHexes = getPlayerWorkerHexIds(
    params.boardState,
    params.activeSeat,
  );
  if (params.mode === "produce" || params.mode === "trade")
    return new Set(workerHexes);
  const eligible = new Set<HexId>();
  for (const hexId of workerHexes) {
    const def = getHexDef(hexId);
    if (def.terrain === "home" || def.terrain === "lake") continue;
    if (
      params.mode === "build" &&
      (def.terrain === "factory" ||
        getStructureOnHex(params.boardState, hexId) !== null)
    )
      continue;
    eligible.add(hexId);
  }
  return eligible;
}

function computeUnitSlotOffset(
  unit: UnitEntity,
  unitsOnHex: readonly UnitEntity[],
): { readonly dx: number; readonly dz: number } {
  if (unit.kind === "character") return { dx: 0, dz: 0.36 };
  if (unit.kind === "mech") {
    const mechs = unitsOnHex.filter((u) => u.kind === "mech");
    const idx = mechs.findIndex((u) => u.id === unit.id);
    return {
      dx: mechs.length <= 1 ? 0 : (idx - (mechs.length - 1) / 2) * 0.64,
      dz: -0.05,
    };
  }
  const workers = unitsOnHex.filter((u) => u.kind === "worker");
  const idx = workers.findIndex((u) => u.id === unit.id);
  const col = idx % 4;
  const row = Math.floor(idx / 4);
  const rowCount = Math.min(4, Math.max(workers.length, 1) - row * 4);
  return { dx: (col - (rowCount - 1) / 2) * 0.3, dz: -0.48 - row * 0.24 };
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
  boardState: CanonicalGameState,
  input: Board3DSyncInput,
): void {
  if (!input.isMoveModeActive || input.selectedUnitId === null) return;
  const moveCtx = computeMoveContext(input.state, input.activeSeat);
  const hasCarryCargo =
    input.pendingCarriedWorkerIds.length > 0 ||
    input.pendingCarriedResourceIds.length > 0;
  const reachable = computeReachableHexes(
    boardState,
    input.activeSeat,
    input.selectedUnitId,
    {
      isFactoryMove: moveCtx.isFactoryMove,
      hasCarryCargo,
    },
  );
  for (const dest of reachable.values()) {
    const color = dest.triggersCombat
      ? "#ff6454"
      : dest.retreatsEnemyWorkers > 0
        ? "#f39c12"
        : "#5ce07f";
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
  boardState: CanonicalGameState,
  input: Board3DSyncInput,
): void {
  if (input.boardPickMode === null) return;
  const eligible = computeBoardPickEligibleHexes({
    boardState,
    activeSeat: input.activeSeat,
    mode: input.boardPickMode,
  });
  for (const hexId of eligible) {
    const picked = input.boardPickedHexIds.includes(hexId);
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
  if (!params.input.isMoveModeActive) return;
  for (const entry of params.unitVisuals.values()) {
    if (entry.ownerSeat !== params.input.activeSeat) continue;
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
  assets: ModelAssetLibrary,
): void {
  clearGroup(group);
  for (const hex of BOARD_HEXES) {
    const center = hexToWorldXZ(hex.id);
    const structure = getStructureOnHex(boardState, hex.id);
    const owner =
      structure === null ? undefined : boardState.players[structure.ownerSeat];
    if (structure !== null && owner !== undefined) {
      const obj = assets.createStructureObject({
        kind: structure.kind,
        faction: owner.faction,
      });
      obj.position.set(center.x, 0.005, center.z - 0.72);
      group.add(obj);
    }
    if (boardState.encounterTokens.includes(hex.id)) {
      const encObj = assets.createEncounterObject();
      encObj.position.set(center.x + 0.56, 0.005, center.z - 0.44);
      group.add(encObj);
    }
    const byType = new Map<string, number>();
    for (const res of getResourcesOnHex(boardState, hex.id)) {
      const stackIdx = byType.get(res.type) ?? 0;
      byType.set(res.type, stackIdx + 1);
      const typeIdx = [...byType.keys()].indexOf(res.type);
      const obj = assets.createResourceObject(res.type);
      obj.position.set(
        center.x - 0.42 + typeIdx * 0.34,
        0.005 + stackIdx * 0.21,
        center.z + 0.7,
      );
      group.add(obj);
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
  for (const step of steps) {
    const fromLoc = state.units[step.unitId]?.location;
    if (fromLoc === null || fromLoc === undefined) continue;
    const from = hexToWorldXZ(fromLoc);
    const to = hexToWorldXZ(step.toHexId);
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
}

function shortestAngleDiff(from: number, to: number): number {
  let diff = (to - from) % (Math.PI * 2);
  if (diff > Math.PI) diff -= Math.PI * 2;
  if (diff < -Math.PI) diff += Math.PI * 2;
  return diff;
}

function syncSingleUnitEntry(ctx: {
  readonly unit: UnitEntity;
  readonly location: HexId;
  readonly destVec: THREE.Vector3;
  readonly modelKey: string;
  readonly hasModel: boolean;
  readonly faction: CanonicalGameState["players"][number]["faction"];
  readonly assets: ModelAssetLibrary;
  readonly unitGroup: THREE.Group;
  readonly unitVisuals: Map<string, UnitVisualEntry>;
  readonly hitMap: WeakMap<THREE.Object3D, PickHitResult>;
}): void {
  const existing = ctx.unitVisuals.get(ctx.unit.id);
  if (
    existing?.modelKey !== ctx.modelKey ||
    existing.hadModel !== ctx.hasModel
  ) {
    if (existing !== undefined) {
      ctx.unitGroup.remove(existing.group);
      disposeObjectSubtree(existing.group);
    }
    const piece = ctx.assets.createUnitObject({
      kind: ctx.unit.kind,
      faction: ctx.faction,
    });
    const startVec =
      existing === undefined
        ? ctx.destVec.clone()
        : existing.currentPos.clone();
    const yaw = existing === undefined ? 0 : existing.currentYaw;
    piece.position.copy(startVec);
    piece.rotation.y = yaw;
    ctx.hitMap.set(piece, {
      kind: "unit",
      unitId: ctx.unit.id,
      ownerSeat: ctx.unit.ownerSeat,
      hexId: ctx.location,
    });
    ctx.unitGroup.add(piece);
    const prevHexId = existing?.hexId;
    const hexChanged = prevHexId !== undefined && prevHexId !== ctx.location;
    ctx.unitVisuals.set(ctx.unit.id, {
      id: ctx.unit.id,
      ownerSeat: ctx.unit.ownerSeat,
      modelKey: ctx.modelKey,
      group: piece,
      currentPos: startVec,
      startPos: startVec.clone(),
      targetPos: ctx.destVec,
      hexId: ctx.location,
      moveProgress: hexChanged ? 0 : 1,
      currentYaw: yaw,
      targetYaw: hexChanged
        ? Math.atan2(ctx.destVec.x - startVec.x, ctx.destVec.z - startVec.z)
        : yaw,
      hadModel: ctx.hasModel,
    });
    return;
  }
  if (existing.hexId !== ctx.location) {
    existing.startPos.copy(existing.currentPos);
    existing.targetPos.copy(ctx.destVec);
    existing.hexId = ctx.location;
    existing.moveProgress = 0;
    existing.targetYaw = Math.atan2(
      ctx.destVec.x - existing.currentPos.x,
      ctx.destVec.z - existing.currentPos.z,
    );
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
}): Board3DSceneController {
  const scene = new THREE.Scene();
  scene.background = new THREE.Color("#14120f");
  scene.fog = new THREE.FogExp2("#14120f", 0.003);
  const { boardSurfaceGroup, tileMeshes, fallbackBoardMesh } =
    createTabletopLightsAndSlab(scene);
  const proceduralGroup = createProceduralBoardGroup();
  const hexGridGroup = createHexGridGroup();
  const territoryGroup = new THREE.Group();
  const hexPickGroup = new THREE.Group();
  const highlightGroup = new THREE.Group();
  const activeHaloGroup = new THREE.Group();
  const staticTokenGroup = new THREE.Group();
  const unitGroup = new THREE.Group();
  const arcGroup = new THREE.Group();
  scene.add(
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
    return { hexId: hex.id, worldPos: new THREE.Vector3(pos.x, 0.05, pos.z) };
  });

  const assets = createModelAssetLibrary();
  const texLoader = new THREE.TextureLoader();
  let loadedFallbackUrl: string | null = null;
  let fallbackTex: THREE.Texture | null = null;
  const loadedTileUrls = new Map<string, string>();
  const tileTextures = new Map<string, THREE.Texture>();
  const unitVisuals = new Map<string, UnitVisualEntry>();
  const activeUnitHalos: THREE.Mesh[] = [];
  const raycaster = new THREE.Raycaster();
  const projVec = new THREE.Vector3();
  let activeSeatCached = 0;
  let disposed = false;

  const ensureTiledBoard = (input: Board3DSyncInput): void => {
    boardSurfaceGroup.visible = true;
    fallbackBoardMesh.visible = false;
    const maxAniso = params.renderer.capabilities.getMaxAnisotropy();
    for (let tr = 0; tr < 2; tr += 1) {
      for (let tc = 0; tc < 4; tc += 1) {
        const key = `tile_${String(tc)}_${String(tr)}`;
        const url = input.getAssetUrl(
          `board/map_tile_${String(tc)}_${String(tr)}`,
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
          if (disposed) {
            tex.dispose();
            return;
          }
          tileTextures.get(key)?.dispose();
          tileTextures.set(key, tex);
          applyBoardTextureToMesh(mesh, tex, maxAniso);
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
      if (disposed) {
        tex.dispose();
        return;
      }
      fallbackTex?.dispose();
      fallbackTex = tex;
      applyBoardTextureToMesh(fallbackBoardMesh, tex, maxAniso);
      proceduralGroup.visible = false;
      params.onAssetUpdated();
    });
  };

  const sync: Board3DSceneController["sync"] = (input) => {
    activeSeatCached = input.activeSeat;
    hexGridGroup.visible = input.showHexGrid;
    assets.preload({
      has3dModels: input.has3dModels,
      getModelUrl: input.getModelUrl,
      getAssetUrl: input.getAssetUrl,
      maxAnisotropy: params.renderer.capabilities.getMaxAnisotropy(),
      onAssetLoaded: params.onAssetUpdated,
    });
    ensureBoardTexture(input);
    const boardState = toBoardStateForMovement(input.state);
    populateStaticTokens(staticTokenGroup, boardState, assets);
    const activeIds = new Set<string>();
    const byHex = new Map<HexId, readonly UnitEntity[]>(
      BOARD_HEXES.map((h) => [h.id, getUnitsOnHex(boardState, h.id)]),
    );
    for (const unit of Object.values(boardState.units)) {
      const owner = boardState.players[unit.ownerSeat];
      if (owner === undefined || unit.location === null) continue;
      activeIds.add(unit.id);
      const prefix =
        unit.kind === "character"
          ? "char"
          : unit.kind === "mech"
            ? "mech"
            : "worker";
      const modelKey = `${prefix}_${owner.faction}`;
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
        modelKey,
        hasModel: assets.hasModelKey(modelKey),
        faction: owner.faction,
        assets,
        unitGroup,
        unitVisuals,
        hitMap,
      });
    }
    for (const [id, entry] of unitVisuals.entries()) {
      if (activeIds.has(id)) continue;
      unitGroup.remove(entry.group);
      disposeObjectSubtree(entry.group);
      unitVisuals.delete(id);
    }
    syncTerritoryBorders(territoryGroup, boardState);
    clearGroup(highlightGroup);
    syncReachableHighlights(highlightGroup, boardState, input);
    syncBoardPickHighlights(highlightGroup, boardState, input);
    syncSelectionHighlights({
      highlightGroup,
      activeHaloGroup,
      activeUnitHalos,
      boardState,
      input,
      unitVisuals,
    });
    populateMoveArcs(arcGroup, input.state, input.pendingMoveSteps);
  };

  const tick: Board3DSceneController["tick"] = (elapsedSec, deltaSec) => {
    for (const entry of unitVisuals.values()) {
      if (entry.moveProgress < 1) {
        entry.moveProgress = Math.min(
          1,
          entry.moveProgress + Math.max(deltaSec, 0) / 0.45,
        );
        const t = entry.moveProgress;
        const eased = t < 0.5 ? 4 * t * t * t : 1 - Math.pow(-2 * t + 2, 3) / 2;
        entry.currentPos.lerpVectors(entry.startPos, entry.targetPos, eased);
        entry.group.position.set(
          entry.currentPos.x,
          entry.currentPos.y + Math.sin(t * Math.PI) * 0.65,
          entry.currentPos.z,
        );
        entry.currentYaw +=
          shortestAngleDiff(entry.currentYaw, entry.targetYaw) *
          Math.min(1, deltaSec * 12);
        entry.group.rotation.y = entry.currentYaw;
      } else {
        const bob =
          entry.ownerSeat === activeSeatCached
            ? Math.sin(elapsedSec * 2.8 + entry.targetPos.x) * 0.042
            : 0;
        entry.group.position.set(
          entry.currentPos.x,
          entry.currentPos.y + bob,
          entry.currentPos.z,
        );
      }
    }
    const pulse = 0.5 + 0.5 * Math.sin(elapsedSec * 4.2);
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
  }) => {
    raycaster.setFromCamera(new THREE.Vector2(ndcX, ndcY), camera);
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
    for (const tex of tileTextures.values()) tex.dispose();
    tileTextures.clear();
    clearGroup(boardSurfaceGroup);
    disposeObjectSubtree(fallbackBoardMesh);
    for (const g of [
      proceduralGroup,
      hexGridGroup,
      territoryGroup,
      hexPickGroup,
      highlightGroup,
      activeHaloGroup,
      staticTokenGroup,
      unitGroup,
      arcGroup,
    ])
      clearGroup(g);
    unitVisuals.clear();
    assets.dispose();
  };

  return { scene, sync, tick, pickAtNdc, getProjectedHexMarkers, dispose };
}
