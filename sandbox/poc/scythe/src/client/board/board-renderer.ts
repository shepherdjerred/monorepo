import {
  Assets,
  Container,
  Graphics,
  Sprite,
  Text,
  type Texture,
} from "pixi.js";
import {
  BOARD_HEXES,
  HEX_RADIUS,
  getHexPixelCenter,
  getHexPolygonPoints,
  isRiverBetween,
} from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { PLAYER_MATS } from "#engine/data/player-mats.ts";
import {
  getHexController,
  getResourcesOnHex,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import {
  type ReachableDestination,
  computeReachableHexes,
} from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  EdgeDir,
  FactionId,
  HexDef,
  HexId,
  StructureKind,
  TerrainId,
  UnitEntity,
} from "#engine/types/state.ts";

export const BOARD_WORLD_BOUNDS = {
  width: 1520,
  height: 1100,
  centerX: 748.5,
  centerY: 532.8,
} as const;

export type BoardSceneLayers = {
  readonly root: Container;
  readonly backdropLayer: Container;
  readonly terrainLayer: Container;
  readonly riverLayer: Container;
  readonly highlightLayer: Container;
  readonly tokenLayer: Container;
  readonly arrowLayer: Container;
};

export type UnitHitTarget = {
  readonly unitId: string;
  readonly ownerSeat: number;
  readonly hexId: HexId;
  readonly x: number;
  readonly y: number;
  readonly radius: number;
};

export type BoardRenderInput = {
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly selectedHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly mode: "steam" | "procedural";
  readonly textures: ReadonlyMap<string, Texture>;
};

export type MoveModeContext = {
  readonly isMoveMode: boolean;
  readonly isFactoryMove: boolean;
  readonly maxUnits: number;
};

const TERRAIN_FILL_COLORS: Readonly<Record<TerrainId, string>> = {
  forest: "#244229",
  farm: "#c29537",
  mountain: "#57606a",
  tundra: "#6f8ca6",
  village: "#8a593b",
  lake: "#1b4d7a",
  factory: "#9b6628",
  home: "#3b352d",
};
const TERRAIN_ACCENT_COLORS: Readonly<Record<TerrainId, string>> = {
  forest: "#152919",
  farm: "#9c7220",
  mountain: "#8a95a1",
  tundra: "#b7cfe3",
  village: "#c78d63",
  lake: "#4c8cc4",
  factory: "#e3ac46",
  home: "#d9c7a3",
};
const RESOURCE_COLORS: Readonly<Record<ResourceType, string>> = {
  food: "#d97706",
  wood: "#7c4a24",
  metal: "#94a3b8",
  oil: "#1e293b",
};
const RESOURCE_SHORT: Readonly<Record<ResourceType, string>> = {
  food: "F",
  wood: "W",
  metal: "M",
  oil: "O",
};
const STRUCTURE_SHORT: Readonly<Record<StructureKind, string>> = {
  mill: "ML",
  mine: "MN",
  monument: "MO",
  armory: "AR",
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
const STEAM_TEXTURE_KEYS: readonly string[] = [
  "board/map_center",
  "board/map_main",
  "factions/polania",
  "factions/saxony",
  "factions/crimea",
  "factions/rusviet",
  "factions/nordic",
  "icons/encounter",
  "icons/food",
  "icons/wood",
  "icons/metal",
  "icons/oil",
  "icons/mill",
  "icons/mine",
  "icons/monument",
  "icons/armory",
  "icons/worker",
  "icons/factory",
];

export function getFactionColorHex(faction: FactionId): string {
  return FACTIONS[faction].colorHex;
}

/** Adapts `ViewerGameState` to `CanonicalGameState` for engine movement/control queries. */
export function toBoardStateForMovement(
  viewer: ViewerGameState,
): CanonicalGameState {
  return {
    ...viewer,
    seed: 0,
    prng: { s0: 0, s1: 0, s2: 0, s3: 0 },
    players: viewer.players.map((p) => ({
      ...p,
      combatCardIds: p.secretCombatCardIds ?? [],
      secretObjectiveIds: p.secretObjectiveIds ?? [],
    })),
    combatDrawPile: [],
    combatDiscardPile: [],
    encounterDrawPile: [],
    encounterDiscardPile: [],
    objectiveDrawPile: [],
    factoryPool: [],
    unusedFactoryPool: [],
    turn: {
      ...viewer.turn,
      activeCombat:
        viewer.turn.activeCombat === null
          ? null
          : {
              ...viewer.turn.activeCombat,
              autoAbilitiesApplied: false,
              attackerBid: null,
              defenderBid: null,
            },
      lastTurnStartSeq: 0,
      lastUndoBarrierSeq: 0,
    },
  };
}

export function computeMoveContext(
  state: ViewerGameState,
  seatIndex: number,
): MoveModeContext {
  const blocked =
    state.phase !== "playing" ||
    state.turn.activeSeat !== seatIndex ||
    state.turn.activeCombat !== null ||
    state.turn.pendingCombats.length > 0 ||
    state.turn.pendingEncounter !== null ||
    state.turn.pendingFactoryClaim;
  if (blocked) return { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };

  const secIdx = state.turn.selectedSectionIndex;
  if (secIdx === "factory") {
    return state.turn.topRowCompleted && !state.turn.bottomRowCompleted
      ? { isMoveMode: true, isFactoryMove: true, maxUnits: 1 }
      : { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };
  }
  if (secIdx === null || state.turn.topRowCompleted)
    return { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };

  const player = state.players[seatIndex];
  const section =
    player === undefined
      ? undefined
      : PLAYER_MATS[player.playerMat].sections[secIdx];
  if (player === undefined || section?.top.action !== "move_gain") {
    return { isMoveMode: false, isFactoryMove: false, maxUnits: 0 };
  }
  const upgrades = player.upgradesDone.filter(
    (entry) => Number(entry.split(":")[0]) === secIdx,
  ).length;
  return {
    isMoveMode: true,
    isFactoryMove: false,
    maxUnits: upgrades >= 2 ? 3 : 2,
  };
}

function isPointInHex(x: number, y: number, hexId: HexId): boolean {
  const pts = getHexPolygonPoints(hexId, HEX_RADIUS);
  let inside = false;
  for (let i = 0, j = pts.length - 1; i < pts.length; j = i, i += 1) {
    const pi = pts[i];
    const pj = pts[j];
    if (
      pi !== undefined &&
      pj !== undefined &&
      pi.y > y !== pj.y > y &&
      x < ((pj.x - pi.x) * (y - pi.y)) / (pj.y - pi.y) + pi.x
    ) {
      inside = !inside;
    }
  }
  return inside;
}

export function findHexAtWorldPoint(x: number, y: number): HexId | null {
  for (const hex of BOARD_HEXES) {
    if (isPointInHex(x, y, hex.id)) return hex.id;
  }
  return null;
}

export function findUnitHitAtWorldPoint(
  targets: readonly UnitHitTarget[],
  x: number,
  y: number,
): UnitHitTarget | null {
  for (const target of targets) {
    const dx = x - target.x;
    const dy = y - target.y;
    if (dx * dx + dy * dy <= (target.radius + 4) * (target.radius + 4))
      return target;
  }
  return null;
}

export async function loadBoardTextures(
  mode: "steam" | "procedural",
  getAssetUrl: (key: string) => string | null,
): Promise<ReadonlyMap<string, Texture>> {
  const loaded = new Map<string, Texture>();
  if (mode !== "steam") return loaded;
  await Promise.allSettled(
    STEAM_TEXTURE_KEYS.map(async (key) => {
      const url = getAssetUrl(key);
      if (url === null) return;
      const texture: Texture = await Assets.load(url);
      loaded.set(key, texture);
    }),
  );
  return loaded;
}

export function createBoardSceneLayers(root: Container): BoardSceneLayers {
  const backdropLayer = new Container();
  const terrainLayer = new Container();
  const riverLayer = new Container();
  const highlightLayer = new Container();
  const tokenLayer = new Container();
  const arrowLayer = new Container();
  root.addChild(
    backdropLayer,
    terrainLayer,
    riverLayer,
    highlightLayer,
    tokenLayer,
    arrowLayer,
  );
  return {
    root,
    backdropLayer,
    terrainLayer,
    riverLayer,
    highlightLayer,
    tokenLayer,
    arrowLayer,
  };
}

function clearLayer(layer: Container): void {
  for (const child of layer.removeChildren()) child.destroy({ children: true });
}

function drawBadgeText(
  layer: Container,
  label: string,
  pos: { readonly x: number; readonly y: number },
  fill: string,
): void {
  const txt = new Text({
    text: label,
    style: {
      fontFamily: "ui-sans-serif, system-ui, sans-serif",
      fontSize: 10,
      fontWeight: "700",
      fill,
    },
  });
  txt.anchor.set(0.5);
  txt.position.set(pos.x, pos.y);
  layer.addChild(txt);
}

function drawSteamBackdrop(
  layer: Container,
  textures: ReadonlyMap<string, Texture>,
): void {
  const bg = new Graphics();
  bg.rect(-400, -400, 2400, 1900).fill({ color: "#161411" });
  layer.addChild(bg);

  const mainTex = textures.get("board/map_main");
  if (mainTex !== undefined) {
    const mainSprite = new Sprite(mainTex);
    mainSprite.scale.set(4.3254, 4.3254);
    mainSprite.position.set(-4852, -2236);
    mainSprite.alpha = 0.72;
    layer.addChild(mainSprite);
  }
  const centerTex = textures.get("board/map_center");
  if (centerTex !== undefined) {
    const centerSprite = new Sprite(centerTex);
    centerSprite.scale.set(0.7667, 0.768);
    centerSprite.position.set(-44, -245);
    layer.addChild(centerSprite);
  }
}

function drawTerrainMotif(
  g: Graphics,
  hex: HexDef,
  center: { readonly x: number; readonly y: number },
): void {
  const accent = TERRAIN_ACCENT_COLORS[hex.terrain];
  switch (hex.terrain) {
    case "mountain": {
      g.moveTo(center.x - 20, center.y + 12)
        .lineTo(center.x - 5, center.y - 14)
        .lineTo(center.x + 8, center.y + 12)
        .moveTo(center.x + 2, center.y + 12)
        .lineTo(center.x + 14, center.y - 8)
        .lineTo(center.x + 24, center.y + 12)
        .stroke({ width: 2.5, color: accent, alpha: 0.8 });
      break;
    }
    case "forest": {
      g.moveTo(center.x - 12, center.y + 10)
        .lineTo(center.x - 12, center.y - 10)
        .moveTo(center.x + 12, center.y + 10)
        .lineTo(center.x + 12, center.y - 8)
        .stroke({ width: 3, color: accent, alpha: 0.85 });
      break;
    }
    case "factory": {
      g.circle(center.x, center.y, 24).stroke({
        width: 3,
        color: accent,
        alpha: 0.9,
      });
      g.circle(center.x, center.y, 10).fill({ color: accent, alpha: 0.85 });
      break;
    }
    case "lake": {
      g.moveTo(center.x - 18, center.y - 4)
        .lineTo(center.x + 18, center.y - 4)
        .moveTo(center.x - 14, center.y + 8)
        .lineTo(center.x + 14, center.y + 8)
        .stroke({ width: 2.5, color: accent, alpha: 0.65 });
      break;
    }
    case "farm":
    case "tundra":
    case "village":
    case "home": {
      break;
    }
  }
}

function drawHomeEmblem(
  layer: Container,
  faction: FactionId,
  center: { readonly x: number; readonly y: number },
  textures: ReadonlyMap<string, Texture>,
): void {
  const emblemTex = textures.get(`factions/${faction}`);
  if (emblemTex === undefined) {
    drawBadgeText(
      layer,
      FACTIONS[faction].name.slice(0, 3).toUpperCase(),
      { x: center.x, y: center.y - 24 },
      faction === "polania" ? "#1f2937" : "#fef3c7",
    );
    return;
  }
  const sprite = new Sprite(emblemTex);
  sprite.anchor.set(0.5);
  sprite.width = 46;
  sprite.height = 46;
  sprite.position.set(center.x, center.y);
  layer.addChild(sprite);
}

function drawHexTile(
  layer: Container,
  hex: HexDef,
  isSteam: boolean,
  textures: ReadonlyMap<string, Texture>,
): void {
  const flatPts = getHexPolygonPoints(hex.id, HEX_RADIUS).flatMap((pt) => [
    pt.x,
    pt.y,
  ]);
  const g = new Graphics();
  if (isSteam) {
    g.poly(flatPts, true).stroke({ width: 1.5, color: "#e6d4b3", alpha: 0.28 });
    layer.addChild(g);
    return;
  }
  const fillColor =
    hex.terrain === "home" && hex.homeFaction !== null
      ? getFactionColorHex(hex.homeFaction)
      : TERRAIN_FILL_COLORS[hex.terrain];
  g.poly(flatPts, true)
    .fill({ color: fillColor, alpha: 0.96 })
    .stroke({ width: 2, color: "#1a1714", alpha: 0.85 });
  const center = getHexPixelCenter(hex.id);
  drawTerrainMotif(g, hex, center);
  layer.addChild(g);
  if (hex.terrain === "home" && hex.homeFaction !== null)
    drawHomeEmblem(layer, hex.homeFaction, center, textures);
}

function drawSingleRiverEdge(params: {
  readonly g: Graphics;
  readonly hex: HexDef;
  readonly dir: EdgeDir;
  readonly drawn: Set<string>;
  readonly isSteam: boolean;
}): void {
  const nbId = params.hex.neighbors[params.dir];
  const hasRiver =
    params.hex.riverEdges.includes(params.dir) ||
    (nbId !== undefined && isRiverBetween(params.hex.id, nbId));
  const edgeKey =
    nbId === undefined
      ? `${params.hex.id}:${params.dir}`
      : params.hex.id < nbId
        ? `${params.hex.id}:${nbId}`
        : `${nbId}:${params.hex.id}`;
  if (!hasRiver || params.drawn.has(edgeKey)) return;
  params.drawn.add(edgeKey);
  const pts = getHexPolygonPoints(params.hex.id, HEX_RADIUS);
  const [i0, i1] = EDGE_VERTEX_INDEX[params.dir];
  const p0 = pts[i0];
  const p1 = pts[i1];
  if (p0 === undefined || p1 === undefined) return;
  params.g
    .moveTo(p0.x, p0.y)
    .lineTo(p1.x, p1.y)
    .stroke({
      width: params.isSteam ? 7 : 10,
      color: "#0e2f52",
      alpha: params.isSteam ? 0.35 : 0.95,
      cap: "round",
    });
  params.g
    .moveTo(p0.x, p0.y)
    .lineTo(p1.x, p1.y)
    .stroke({
      width: params.isSteam ? 3.5 : 5.5,
      color: "#3b8ed6",
      alpha: params.isSteam ? 0.5 : 0.95,
      cap: "round",
    });
}

function drawRiverEdges(layer: Container, isSteam: boolean): void {
  const g = new Graphics();
  const drawn = new Set<string>();
  for (const hex of BOARD_HEXES) {
    for (const dir of EDGE_DIRS)
      drawSingleRiverEdge({ g, hex, dir, drawn, isSteam });
  }
  layer.addChild(g);
}

function drawReachableOverlay(
  layer: Container,
  dest: ReachableDestination,
): void {
  const flatPts = getHexPolygonPoints(dest.hexId, HEX_RADIUS - 4).flatMap(
    (pt) => [pt.x, pt.y],
  );
  const color = dest.triggersCombat
    ? "#ef4444"
    : dest.retreatsEnemyWorkers > 0
      ? "#f59e0b"
      : "#22c55e";
  const g = new Graphics();
  g.poly(flatPts, true)
    .fill({ color, alpha: 0.24 })
    .stroke({ width: 3, color, alpha: 0.92 });
  const center = getHexPixelCenter(dest.hexId);
  g.circle(center.x + 36, center.y + 34, 10).fill({ color, alpha: 0.92 });
  layer.addChild(g);
  drawBadgeText(
    layer,
    String(dest.steps),
    { x: center.x + 36, y: center.y + 34 },
    "#0f172a",
  );
}

function drawControllerAndCombatRims(
  layer: Container,
  boardState: CanonicalGameState,
  state: ViewerGameState,
): void {
  const g = new Graphics();
  for (const hex of BOARD_HEXES) {
    const controllerSeat = getHexController(boardState, hex.id);
    const player =
      controllerSeat === null ? undefined : state.players[controllerSeat];
    if (player !== undefined) {
      g.poly(
        getHexPolygonPoints(hex.id, HEX_RADIUS - 3).flatMap((pt) => [
          pt.x,
          pt.y,
        ]),
        true,
      ).stroke({
        width: 2.2,
        color: getFactionColorHex(player.faction),
        alpha: 0.65,
      });
    }
  }
  for (const combatHexId of state.turn.pendingCombats) {
    g.poly(
      getHexPolygonPoints(combatHexId, HEX_RADIUS - 5).flatMap((pt) => [
        pt.x,
        pt.y,
      ]),
      true,
    ).stroke({ width: 4, color: "#f97316", alpha: 0.95 });
  }
  if (state.turn.activeCombat !== null) {
    g.poly(
      getHexPolygonPoints(
        state.turn.activeCombat.hexId,
        HEX_RADIUS - 5,
      ).flatMap((pt) => [pt.x, pt.y]),
      true,
    ).stroke({ width: 4, color: "#ef4444", alpha: 0.95 });
  }
  layer.addChild(g);
}

function drawHighlights(
  layer: Container,
  boardState: CanonicalGameState,
  input: BoardRenderInput,
): void {
  drawControllerAndCombatRims(layer, boardState, input.state);
  if (input.selectedUnitId !== null) {
    const moveCtx = computeMoveContext(input.state, input.activeSeat);
    const hasCargo =
      input.pendingCarriedWorkerIds.length > 0 ||
      input.pendingCarriedResourceIds.length > 0;
    const reachable = computeReachableHexes(
      boardState,
      input.activeSeat,
      input.selectedUnitId,
      {
        isFactoryMove: moveCtx.isFactoryMove,
        hasCarryCargo: hasCargo,
      },
    );
    for (const dest of reachable.values()) drawReachableOverlay(layer, dest);
  }
  if (input.selectedHexId !== null) {
    const selG = new Graphics();
    selG
      .poly(
        getHexPolygonPoints(input.selectedHexId, HEX_RADIUS - 2).flatMap(
          (pt) => [pt.x, pt.y],
        ),
        true,
      )
      .stroke({ width: 4, color: "#fbbf24", alpha: 0.98 });
    layer.addChild(selG);
  }
}

function addCenteredSprite(
  layer: Container,
  tex: Texture,
  pos: { readonly x: number; readonly y: number },
  size: number,
): void {
  const sp = new Sprite(tex);
  sp.anchor.set(0.5);
  sp.width = size;
  sp.height = size;
  sp.position.set(pos.x, pos.y);
  layer.addChild(sp);
}

function drawStructureAndEncounter(
  layer: Container,
  boardState: CanonicalGameState,
  hex: HexDef,
  textures: ReadonlyMap<string, Texture>,
): void {
  const center = getHexPixelCenter(hex.id);
  if (boardState.encounterTokens.includes(hex.id)) {
    const encTex = textures.get("icons/encounter");
    const pos = { x: center.x - 34, y: center.y - 28 };
    if (encTex === undefined) {
      const eg = new Graphics();
      eg.circle(pos.x, pos.y, 11)
        .fill({ color: "#14532d" })
        .stroke({ width: 2, color: "#facc15" });
      layer.addChild(eg);
      drawBadgeText(layer, "?", pos, "#fef08a");
    } else {
      addCenteredSprite(layer, encTex, pos, 24);
    }
  }
  const structure = getStructureOnHex(boardState, hex.id);
  if (structure === null) return;
  const owner = boardState.players[structure.ownerSeat];
  const sg = new Graphics();
  sg.roundRect(center.x + 19, center.y - 39, 24, 24, 5)
    .fill({ color: "#18181b", alpha: 0.9 })
    .stroke({
      width: 2.2,
      color:
        owner === undefined ? "#e5e7eb" : getFactionColorHex(owner.faction),
    });
  layer.addChild(sg);
  const structTex = textures.get(`icons/${structure.kind}`);
  const sPos = { x: center.x + 31, y: center.y - 27 };
  if (structTex === undefined) {
    drawBadgeText(layer, STRUCTURE_SHORT[structure.kind], sPos, "#fafaf9");
  } else {
    addCenteredSprite(layer, structTex, sPos, 18);
  }
}

function drawHexEnvironmentTokens(
  layer: Container,
  boardState: CanonicalGameState,
  hex: HexDef,
  textures: ReadonlyMap<string, Texture>,
): void {
  const center = getHexPixelCenter(hex.id);
  if (hex.isTunnel) {
    const tg = new Graphics();
    tg.circle(center.x - 36, center.y + 32, 10)
      .fill({ color: "#1e293b", alpha: 0.92 })
      .stroke({ width: 1.5, color: "#cbd5e1" });
    layer.addChild(tg);
    drawBadgeText(
      layer,
      "T",
      { x: center.x - 36, y: center.y + 32 },
      "#f8fafc",
    );
  }
  drawStructureAndEncounter(layer, boardState, hex, textures);
  const resources = getResourcesOnHex(boardState, hex.id);
  if (resources.length === 0) return;
  const counts = new Map<ResourceType, number>();
  for (const res of resources)
    counts.set(res.type, (counts.get(res.type) ?? 0) + 1);
  const entries = [...counts.entries()];
  const startX = center.x - ((entries.length - 1) * 20) / 2;
  for (const [idx, [kind, count]] of entries.entries()) {
    const rx = startX + idx * 20;
    const ry = center.y + 36;
    const rg = new Graphics();
    rg.roundRect(rx - 9, ry - 9, 18, 18, 4)
      .fill({ color: RESOURCE_COLORS[kind] })
      .stroke({ width: 1.5, color: "#fef3c7" });
    layer.addChild(rg);
    drawBadgeText(
      layer,
      `${RESOURCE_SHORT[kind]}${String(count)}`,
      { x: rx, y: ry },
      "#ffffff",
    );
  }
}

function getUnitRadius(kind: UnitEntity["kind"]): number {
  if (kind === "character") return 14;
  return kind === "mech" ? 12 : 9;
}

function drawSingleUnitToken(
  layer: Container,
  unit: UnitEntity,
  pos: { readonly x: number; readonly y: number },
  input: BoardRenderInput,
): UnitHitTarget {
  const radius = getUnitRadius(unit.kind);
  const owner = input.state.players[unit.ownerSeat];
  const factionColor =
    owner === undefined ? "#e5e7eb" : getFactionColorHex(owner.faction);
  const ug = new Graphics();
  if (unit.id === input.selectedUnitId) {
    ug.circle(pos.x, pos.y, radius + 5).stroke({ width: 3, color: "#38bdf8" });
  } else if (input.pendingCarriedWorkerIds.includes(unit.id)) {
    ug.circle(pos.x, pos.y, radius + 4).stroke({
      width: 2.5,
      color: "#fbbf24",
    });
  }
  if (unit.kind === "mech") {
    ug.roundRect(pos.x - radius, pos.y - radius, radius * 2, radius * 2, 4)
      .fill({ color: factionColor })
      .stroke({ width: 2.2, color: "#0f172a" });
  } else {
    ug.circle(pos.x, pos.y, radius)
      .fill({ color: factionColor })
      .stroke({
        width: unit.kind === "character" ? 2.8 : 1.8,
        color: unit.kind === "character" ? "#fbbf24" : "#f8fafc",
      });
  }
  layer.addChild(ug);
  const glyph =
    unit.kind === "character" ? "C" : unit.kind === "mech" ? "M" : "W";
  drawBadgeText(
    layer,
    glyph,
    pos,
    owner?.faction === "polania" ? "#111827" : "#ffffff",
  );
  return {
    unitId: unit.id,
    ownerSeat: unit.ownerSeat,
    hexId: unit.location ?? "",
    x: pos.x,
    y: pos.y,
    radius,
  };
}

function drawUnitsOnHex(
  layer: Container,
  boardState: CanonicalGameState,
  hexId: HexId,
  input: BoardRenderInput,
): readonly UnitHitTarget[] {
  const units = getUnitsOnHex(boardState, hexId);
  if (units.length === 0) return [];
  const center = getHexPixelCenter(hexId);
  const cols = Math.min(3, units.length);
  return units.map((unit, idx) => {
    const row = Math.floor(idx / 3);
    const col = idx % 3;
    const rowCount =
      row === Math.floor((units.length - 1) / 3)
        ? units.length - row * 3
        : cols;
    return drawSingleUnitToken(
      layer,
      unit,
      {
        x: center.x + (col - (rowCount - 1) / 2) * 26,
        y: center.y - 4 + row * 24,
      },
      input,
    );
  });
}

function drawMoveArrows(
  layer: Container,
  state: ViewerGameState,
  steps: readonly MoveStepInput[],
): void {
  const g = new Graphics();
  for (const step of steps) {
    const unit = state.units[step.unitId];
    if (unit?.location === null || unit?.location === undefined) continue;
    const from = getHexPixelCenter(unit.location);
    const to = getHexPixelCenter(step.toHexId);
    const angle = Math.atan2(to.y - from.y, to.x - from.x);
    const tipX = to.x - Math.cos(angle) * 18;
    const tipY = to.y - Math.sin(angle) * 18;
    g.moveTo(from.x, from.y)
      .lineTo(tipX, tipY)
      .stroke({ width: 4, color: "#facc15", alpha: 0.92, cap: "round" });
    g.moveTo(tipX, tipY)
      .lineTo(
        tipX - 12 * Math.cos(angle - Math.PI / 6),
        tipY - 12 * Math.sin(angle - Math.PI / 6),
      )
      .lineTo(
        tipX - 12 * Math.cos(angle + Math.PI / 6),
        tipY - 12 * Math.sin(angle + Math.PI / 6),
      )
      .closePath()
      .fill({ color: "#facc15", alpha: 0.95 });
  }
  layer.addChild(g);
}

export function renderBoardScene(
  layers: BoardSceneLayers,
  input: BoardRenderInput,
): readonly UnitHitTarget[] {
  for (const layer of [
    layers.backdropLayer,
    layers.terrainLayer,
    layers.riverLayer,
    layers.highlightLayer,
    layers.tokenLayer,
    layers.arrowLayer,
  ]) {
    clearLayer(layer);
  }
  const isSteam = input.mode === "steam";
  if (isSteam) {
    drawSteamBackdrop(layers.backdropLayer, input.textures);
  } else {
    layers.backdropLayer.addChild(
      new Graphics().rect(-400, -400, 2400, 1900).fill({ color: "#1b1915" }),
    );
  }
  for (const hex of BOARD_HEXES)
    drawHexTile(layers.terrainLayer, hex, isSteam, input.textures);
  drawRiverEdges(layers.riverLayer, isSteam);
  const boardState = toBoardStateForMovement(input.state);
  drawHighlights(layers.highlightLayer, boardState, input);

  const allTargets: UnitHitTarget[] = [];
  for (const hex of BOARD_HEXES) {
    drawHexEnvironmentTokens(
      layers.tokenLayer,
      boardState,
      hex,
      input.textures,
    );
    allTargets.push(
      ...drawUnitsOnHex(layers.tokenLayer, boardState, hex.id, input),
    );
  }
  drawMoveArrows(layers.arrowLayer, input.state, input.pendingMoveSteps);
  return allTargets;
}
