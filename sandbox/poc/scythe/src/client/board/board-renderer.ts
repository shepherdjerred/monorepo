import { Assets, Container, Graphics, Sprite, Text, Texture } from "pixi.js";
import {
  BOARD_HEXES,
  HEX_RADIUS,
  getHexPixelCenter,
  getHexPolygonPoints,
  isRiverBetween,
} from "#engine/data/board.ts";
import type { BoardPicker } from "#client/app/board-interaction.ts";
import {
  previewMoves,
  reachableForDraft,
  movementSegments,
} from "#client/board/board-decisions.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import { toBoardStateForMovement } from "#client/board/board-state.ts";
import {
  getHexController,
  getResourcesOnHex,
  getStructureOnHex,
  getUnitsOnHex,
} from "#engine/rules/control.ts";
import { type ReachableDestination } from "#engine/rules/movement.ts";
import type { MoveStepInput } from "#engine/types/commands.ts";
import type { ResourceType } from "#engine/types/effects.ts";
import type { ViewerGameState } from "#engine/types/projection.ts";
import type {
  CanonicalGameState,
  EdgeDir,
  FactionId,
  HexDef,
  HexId,
  TerrainId,
  UnitEntity,
} from "#engine/types/state.ts";

import {
  PRINT_BOUNDS,
  LOWER_CHIP_Y,
  ENCOUNTER_DIAMETER,
  type BoardInk,
} from "#client/board/board-print.ts";
import { homeArtPatches } from "#client/board/home-art.ts";
import {
  destinationColor,
  draftFootprint,
  outerEdges,
} from "#client/board/board-footprint.ts";

export const BOARD_WORLD_BOUNDS = {
  width: 1520,
  height: 1100,
  centerX: 748.5,
  centerY: 532.8,
} as const;

export type BoardSceneLayers = {
  readonly root: Container;
  terrainCache?: {
    readonly mode: BoardRenderInput["mode"];
    readonly textures: BoardRenderInput["textures"];
    readonly roster: string;
    readonly print: BoardInk;
  };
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
  readonly moving: boolean;
  readonly picker: BoardPicker | null;
  readonly state: ViewerGameState;
  readonly activeSeat: number;
  readonly selectedHexId: HexId | null;
  readonly selectedUnitId: string | null;
  readonly pendingMoveSteps: readonly MoveStepInput[];
  readonly pendingCarriedWorkerIds: readonly string[];
  readonly pendingCarriedResourceIds: readonly string[];
  readonly mode: "steam" | "procedural";
  readonly print: BoardInk;
  readonly textures: ReadonlyMap<string, Texture>;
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
];

export function getFactionColorHex(faction: FactionId): string {
  return FACTIONS[faction].colorHex;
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

export function findHexAtWorldPoint(
  x: number,
  y: number,
  visible: ReadonlySet<string>,
): HexId | null {
  for (const hex of BOARD_HEXES) {
    if (visible.has(hex.id) && isPointInHex(x, y, hex.id)) return hex.id;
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
  getAssetUrl: (key: string, quality?: "standard" | "high") => string | null,
): Promise<ReadonlyMap<string, Texture>> {
  const loaded = new Map<string, Texture>();
  if (mode !== "steam") return loaded;
  const compact = globalThis.matchMedia("(max-width: 600px)").matches;
  await Promise.allSettled(
    STEAM_TEXTURE_KEYS.map(async (key) => {
      const url = getAssetUrl(
        key,
        !compact && key.startsWith("board/") ? "high" : "standard",
      );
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

const paintedMasks = new WeakMap<Texture, ReturnType<typeof buildMasks>>();
function buildMasks(texture: Texture, layout: "main" | "center") {
  const image: unknown = texture.source.resource;
  if (!(image instanceof HTMLImageElement || image instanceof ImageBitmap))
    throw new TypeError("Expected Pixi to load the board as an image");
  return homeArtPatches(image, texture.width, texture.height, layout).map(
    (p) => ({
      ...p,
      texture: Texture.from(p.canvas),
    }),
  );
}
function coverHomes(
  layer: Container,
  sprite: Sprite,
  layout: "main" | "center",
  active: readonly string[],
) {
  const tex = sprite.texture;
  const patches = paintedMasks.get(tex) ?? buildMasks(tex, layout);
  paintedMasks.set(tex, patches);
  for (const p of patches) {
    if (active.includes(p.faction)) continue;
    const cover = new Sprite(p.texture);
    cover.anchor.set(0.5);
    cover.position.set(
      sprite.x + p.u * sprite.width,
      sprite.y + p.v * sprite.height,
    );
    cover.width = p.width * sprite.width;
    cover.height = p.height * sprite.height;
    cover.alpha = sprite.alpha;
    layer.addChild(cover);
  }
}
function drawSteamBackdrop(
  layer: Container,
  textures: ReadonlyMap<string, Texture>,
  active: readonly string[],
): void {
  const bg = new Graphics();
  bg.rect(-400, -400, 2400, 1900).fill({ color: "#161411" });
  layer.addChild(bg);

  const mainTex = textures.get("board/map_main");
  if (mainTex !== undefined) {
    const mainSprite = new Sprite(mainTex);
    mainSprite.setSize(2560 * 4.3254, 1280 * 4.3254);
    mainSprite.position.set(-4852, -2236);
    mainSprite.alpha = 0.72;
    layer.addChild(mainSprite);
    if (!textures.has("board/map_center"))
      coverHomes(layer, mainSprite, "main", active);
  }
  const centerTex = textures.get("board/map_center");
  if (centerTex !== undefined) {
    const centerSprite = new Sprite(centerTex);
    centerSprite.setSize(2048 * 0.7667, 2048 * 0.768);
    centerSprite.position.set(-44, -245);
    layer.addChild(centerSprite);
    coverHomes(layer, centerSprite, "center", active);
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
    case "factory":
      break;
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
  input: BoardRenderInput,
  active: readonly string[],
): void {
  const flatPts = getHexPolygonPoints(hex.id, HEX_RADIUS).flatMap((pt) => [
    pt.x,
    pt.y,
  ]);
  const g = new Graphics();
  if (input.mode === "steam") {
    g.poly(flatPts, true).stroke({ width: 1.5, color: "#e6d4b3", alpha: 0.28 });
    layer.addChild(g);
    return;
  }
  const fillColor =
    hex.homeFaction !== null && active.includes(hex.homeFaction)
      ? getFactionColorHex(hex.homeFaction)
      : TERRAIN_FILL_COLORS[hex.terrain];
  g.poly(flatPts, true)
    .fill({ color: fillColor, alpha: 0.96 })
    .stroke({ width: 2, color: "#1a1714", alpha: 0.85 });
  const center = getHexPixelCenter(hex.id);
  drawTerrainMotif(g, hex, center);
  layer.addChild(g);
  if (hex.homeFaction !== null && active.includes(hex.homeFaction))
    drawHomeEmblem(layer, hex.homeFaction, center, input.textures);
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

function drawRiverEdges(
  layer: Container,
  isSteam: boolean,
  visible: ReadonlySet<string>,
): void {
  const g = new Graphics();
  for (const [a, b] of outerEdges(visible)) {
    g.moveTo(a.x, a.y)
      .lineTo(b.x, b.y)
      .stroke({ color: "#392e21", width: 7, cap: "round" });
    g.moveTo(a.x, a.y)
      .lineTo(b.x, b.y)
      .stroke({ color: "#deca94", width: 3, cap: "round" });
  }
  const drawn = new Set<string>();
  for (const hex of BOARD_HEXES) {
    if (!visible.has(hex.id)) continue;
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
  const color = destinationColor(dest);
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
  for (const hexId of new Set([
    ...(input.picker?.eligibleHexIds ?? []),
    ...(input.picker?.selectedHexIds ?? []),
  ])) {
    const picked = input.picker?.selectedHexIds?.includes(hexId) ?? false;
    layer.addChild(
      new Graphics()
        .poly(
          getHexPolygonPoints(hexId, HEX_RADIUS - 6).flatMap((p) => [p.x, p.y]),
          true,
        )
        .fill({ color: picked ? "#eed077" : "#9ddfc7", alpha: 0.22 })
        .stroke({ color: picked ? "#fff2ac" : "#9fe6c9", width: 4 }),
    );
  }
  if (input.moving && input.selectedUnitId !== null) {
    const reachable = reachableForDraft(input);
    for (const dest of reachable.values()) drawReachableOverlay(layer, dest);
  }
  if (
    input.selectedHexId !== null &&
    draftFootprint(input).has(input.selectedHexId)
  ) {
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

const printTextures = new WeakMap<HTMLCanvasElement, Texture>();
function printTexture(canvas: HTMLCanvasElement) {
  const cached = printTextures.get(canvas);
  if (cached) return cached;
  const texture = Texture.from(canvas);
  printTextures.set(canvas, texture);
  return texture;
}
function drawBoardInk(layer: Container, ink: BoardInk) {
  const sprite = new Sprite(printTexture(ink.surface));
  sprite.position.set(PRINT_BOUNDS.left, PRINT_BOUNDS.top);
  sprite.width = PRINT_BOUNDS.width;
  sprite.height = PRINT_BOUNDS.height;
  layer.addChild(sprite);
}
function drawStructureAndEncounter(
  layer: Container,
  boardState: CanonicalGameState,
  hex: HexDef,
  input: BoardRenderInput,
): void {
  const center = getHexPixelCenter(hex.id);
  if (boardState.encounterTokens.includes(hex.id)) {
    addCenteredSprite(
      layer,
      printTexture(input.print.encounter),
      { x: center.x, y: center.y + HEX_RADIUS * LOWER_CHIP_Y },
      HEX_RADIUS * ENCOUNTER_DIAMETER,
    );
  }
  const structure = getStructureOnHex(boardState, hex.id);
  if (structure === null) return;
  const owner = boardState.players[structure.ownerSeat];
  if (!owner) throw new Error(`Missing faction for ${structure.id}`);
  addCenteredSprite(
    layer,
    printTexture(input.print.pieceFace(structure.kind, owner.faction)),
    { x: center.x + 31, y: center.y - 21 },
    24,
  );
}

function drawHexEnvironmentTokens(
  layer: Container,
  boardState: CanonicalGameState,
  hex: HexDef,
  input: BoardRenderInput,
): void {
  const center = getHexPixelCenter(hex.id);
  drawStructureAndEncounter(layer, boardState, hex, input);
  const resources = getResourcesOnHex(boardState, hex.id);
  if (resources.length === 0) return;
  const counts = new Map<ResourceType, number>();
  for (const res of resources)
    counts.set(res.type, (counts.get(res.type) ?? 0) + 1);
  const entries = [...counts.entries()];
  const startX = center.x - ((entries.length - 1) * 20) / 2;
  for (const [idx, [kind, count]] of entries.entries()) {
    const rx = startX + idx * 20;
    const ry =
      center.y +
      (hex.isTunnel || boardState.encounterTokens.includes(hex.id) ? 17 : 36);
    addCenteredSprite(
      layer,
      printTexture(input.print.pieceFace(kind, undefined, count)),
      { x: rx, y: ry },
      22,
    );
  }
}

function getUnitRadius(kind: UnitEntity["kind"]): number {
  if (kind === "character") return 14;
  return kind === "mech" ? 13 : 11;
}

function drawSingleUnitToken(
  layer: Container,
  unit: UnitEntity,
  pos: { readonly x: number; readonly y: number },
  input: BoardRenderInput,
): UnitHitTarget {
  const radius = getUnitRadius(unit.kind);
  const owner = input.state.players[unit.ownerSeat];
  const ug = new Graphics();
  const staged = input.pendingMoveSteps.some(
    (step) =>
      step.unitId === unit.id || step.carriedWorkerIds.includes(unit.id),
  );
  if (
    !staged &&
    input.moving &&
    input.selectedUnitId === null &&
    unit.ownerSeat === input.activeSeat
  ) {
    ug.circle(pos.x, pos.y, radius + 5).stroke({ width: 3, color: "#8be3f6" });
  }
  if (unit.id === input.selectedUnitId) {
    ug.circle(pos.x, pos.y, radius + 5).stroke({ width: 3, color: "#38bdf8" });
  } else if (input.pendingCarriedWorkerIds.includes(unit.id)) {
    ug.circle(pos.x, pos.y, radius + 4).stroke({
      width: 2.5,
      color: "#fbbf24",
    });
  }
  layer.addChild(ug);
  if (!owner) throw new Error(`Missing faction for ${unit.id}`);
  addCenteredSprite(
    layer,
    printTexture(input.print.pieceFace(unit.kind, owner.faction)),
    pos,
    radius * 2,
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
  for (const segment of movementSegments(state, steps)) {
    const from = getHexPixelCenter(segment.from);
    const to = getHexPixelCenter(segment.to);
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
    layers.highlightLayer,
    layers.tokenLayer,
    layers.arrowLayer,
  ]) {
    clearLayer(layer);
  }
  const active = input.state.players.map((p) => p.faction);
  const visible = draftFootprint(input);
  const roster = [active.join(","), ...visible].join("|");
  if (
    layers.terrainCache?.roster !== roster ||
    layers.terrainCache.mode !== input.mode ||
    layers.terrainCache.print !== input.print ||
    layers.terrainCache.textures !== input.textures
  ) {
    layers.terrainCache = {
      mode: input.mode,
      textures: input.textures,
      roster,
      print: input.print,
    };
    for (const layer of [
      layers.backdropLayer,
      layers.terrainLayer,
      layers.riverLayer,
    ])
      clearLayer(layer);
    const isSteam = input.mode === "steam";
    if (isSteam) {
      drawSteamBackdrop(layers.backdropLayer, input.textures, active);
    } else {
      layers.backdropLayer.addChild(
        new Graphics().rect(-400, -400, 2400, 1900).fill({ color: "#1b1915" }),
      );
    }
    for (const hex of BOARD_HEXES)
      if (visible.has(hex.id))
        drawHexTile(layers.terrainLayer, hex, input, active);
    drawRiverEdges(layers.riverLayer, isSteam, visible);
    drawBoardInk(layers.riverLayer, input.print);
  }
  const boardState =
    input.moving && input.pendingMoveSteps.length > 0
      ? previewMoves(input).board
      : toBoardStateForMovement(input.state);
  drawHighlights(layers.highlightLayer, boardState, input);

  const allTargets: UnitHitTarget[] = [];
  for (const hex of BOARD_HEXES) {
    drawHexEnvironmentTokens(layers.tokenLayer, boardState, hex, input);
    allTargets.push(
      ...drawUnitsOnHex(layers.tokenLayer, boardState, hex.id, input),
    );
  }
  drawMoveArrows(layers.arrowLayer, input.state, input.pendingMoveSteps);
  return allTargets;
}
