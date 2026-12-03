import { Orientation, defineHex, hexToPoint } from "honeycomb-grid";
import type {
  EdgeDir,
  FactionId,
  HexDef,
  HexId,
  TerrainId,
} from "#engine/types/state.ts";

export const HEX_RADIUS = 72;

const BoardHex = defineHex({
  dimensions: HEX_RADIUS,
  orientation: Orientation.POINTY,
});

type RawLayoutCell = {
  readonly x: number;
  readonly y: number;
  readonly raw: string;
};

const RAW_HEX_MAP_LAYOUT: readonly string[] = [
  "   .    Bb   .    .    Bn   .    .    .",
  " .    M    F    Ve6 6W    O6  2V    . ",
  "   L   4Oe   L   1Ot3 2Me6 3F4  4Fe4  .",
  " Bp   W3  6Mt   W    L   1Wt6 3V1  1Br",
  "  4F4  4Ve5  L    X    M2  7Oe   M    .",
  " We5 5W5  5Ft   O    L    Vt1  L    . ",
  "  1M1  1Ve3 2Ve4 4Ot4 4W    Me   O    .",
  " Bs   O    L   1F1  1Me3 2V    F    Bd",
  "   .    .    Bc   V    .    .    .    .",
];

const EDGE_DIRS: readonly EdgeDir[] = ["NW", "W", "SW", "NE", "E", "SE"];

const EDGE_DELTAS: Readonly<
  Record<EdgeDir, (x: number, y: number) => readonly [number, number]>
> = {
  NW: (x, y) => [x - (y % 2), y - 1],
  W: (x, y) => [x - 1, y],
  SW: (x, y) => [x - (y % 2), y + 1],
  NE: (x, y) => [x + 1 - (y % 2), y - 1],
  E: (x, y) => [x + 1, y],
  SE: (x, y) => [x + 1 - (y % 2), y + 1],
};

const EDGE_BIT: Readonly<Record<EdgeDir, number>> = {
  NW: 1,
  W: 2,
  SW: 4,
  NE: 8,
  E: 16,
  SE: 32,
};

const OPPOSITE_EDGE: Readonly<Record<EdgeDir, EdgeDir>> = {
  NW: "SE",
  W: "E",
  SW: "NE",
  NE: "SW",
  E: "W",
  SE: "NW",
};

const TERRAIN_CODE: Readonly<Record<string, TerrainId>> = {
  M: "mountain",
  F: "farm",
  W: "forest",
  O: "tundra",
  V: "village",
  L: "lake",
  X: "factory",
  B: "home",
};

const HOME_CODE: Readonly<
  Record<string, FactionId | "albion_inactive" | "togawa_inactive">
> = {
  p: "polania",
  s: "saxony",
  c: "crimea",
  r: "rusviet",
  n: "nordic",
  b: "albion_inactive",
  d: "togawa_inactive",
};

function isDigitChar(ch: string | undefined): boolean {
  return ch !== undefined && ch >= "0" && ch <= "9";
}

function parseHomeFaction(rawToken: string): FactionId | "skip" {
  const code = rawToken[1];
  const mapped = code === undefined ? undefined : HOME_CODE[code];
  if (mapped === undefined) {
    throw new Error(`Unknown home base code in ${rawToken}`);
  }
  return mapped === "albion_inactive" || mapped === "togawa_inactive"
    ? "skip"
    : mapped;
}

function extractRiverMask(raw: string): {
  readonly stripped: string;
  readonly mask: number;
} {
  let s = raw;
  let mask = 0;
  if (isDigitChar(s[0])) {
    mask |= Number(s[0]);
    s = s.slice(1);
  }
  const last = s.at(-1);
  if (isDigitChar(last)) {
    mask |= Number(last) << 3;
  }
  return { stripped: s, mask };
}

function parseCell(cell: RawLayoutCell): Omit<HexDef, "neighbors"> | null {
  const { stripped, mask } = extractRiverMask(cell.raw);
  const kind = stripped[0];
  if (kind === undefined || kind === ".") {
    return null;
  }
  const terrain = TERRAIN_CODE[kind];
  if (terrain === undefined) {
    throw new Error(`Unknown terrain code ${kind} in ${cell.raw}`);
  }
  let homeFaction: FactionId | null = null;
  if (terrain === "home") {
    const parsedHome = parseHomeFaction(stripped);
    if (parsedHome === "skip") {
      return null;
    }
    homeFaction = parsedHome;
  }
  const riverEdges = EDGE_DIRS.filter((dir) => (mask & EDGE_BIT[dir]) !== 0);
  const q = cell.x - ((cell.y + (cell.y & 1)) >> 1);
  return {
    id: `hex_${String(cell.x)}_${String(cell.y)}`,
    x: cell.x,
    y: cell.y,
    q,
    r: cell.y,
    terrain,
    isTunnel: terrain !== "home" && stripped[1] === "t",
    startsWithEncounter: terrain !== "home" && stripped[1] === "e",
    homeFaction,
    riverEdges,
  };
}

function buildBoardHexes(): readonly HexDef[] {
  const parsed: Omit<HexDef, "neighbors">[] = [];
  const byXY = new Map<string, Omit<HexDef, "neighbors">>();

  for (const [y, row] of RAW_HEX_MAP_LAYOUT.entries()) {
    const tokens = row.trim().split(/\s+/u);
    for (const [x, tok] of tokens.entries()) {
      const cell = parseCell({ x, y, raw: tok });
      if (cell !== null) {
        parsed.push(cell);
        byXY.set(`${String(x)},${String(y)}`, cell);
      }
    }
  }

  return parsed.map((hex) => {
    const neighbors: Partial<Record<EdgeDir, HexId>> = {};
    for (const dir of EDGE_DIRS) {
      const [nx, ny] = EDGE_DELTAS[dir](hex.x, hex.y);
      const nb = byXY.get(`${String(nx)},${String(ny)}`);
      if (nb !== undefined) {
        neighbors[dir] = nb.id;
      }
    }
    return {
      ...hex,
      neighbors,
    };
  });
}

export const BOARD_HEXES: readonly HexDef[] = buildBoardHexes();

export const BOARD_HEX_BY_ID: Readonly<Record<HexId, HexDef>> =
  Object.fromEntries(BOARD_HEXES.map((h) => [h.id, h]));

export const FACTORY_HEX_ID: HexId = "hex_3_4";

export const TUNNEL_HEX_IDS: readonly HexId[] = BOARD_HEXES.filter(
  (h) => h.isTunnel,
).map((h) => h.id);

export const INITIAL_ENCOUNTER_HEX_IDS: readonly HexId[] = BOARD_HEXES.filter(
  (h) => h.startsWithEncounter,
).map((h) => h.id);

export const LAKE_HEX_IDS: readonly HexId[] = BOARD_HEXES.filter(
  (h) => h.terrain === "lake",
).map((h) => h.id);

export const HOME_BASE_BY_FACTION: Readonly<Record<FactionId, HexId>> = {
  polania: "hex_0_3",
  saxony: "hex_0_7",
  crimea: "hex_2_8",
  rusviet: "hex_7_3",
  nordic: "hex_4_0",
};

export function getHexDef(hexId: HexId): HexDef {
  const hex = BOARD_HEX_BY_ID[hexId];
  if (hex === undefined) {
    throw new Error(`Unknown hexId: ${hexId}`);
  }
  return hex;
}

export function isRiverBetween(hexAId: HexId, hexBId: HexId): boolean {
  const hexA = getHexDef(hexAId);
  for (const dir of EDGE_DIRS) {
    if (hexA.neighbors[dir] === hexBId) {
      if (hexA.riverEdges.includes(dir)) {
        return true;
      }
      const hexB = getHexDef(hexBId);
      return hexB.riverEdges.includes(OPPOSITE_EDGE[dir]);
    }
  }
  return false;
}

export function getHexPixelCenter(hexId: HexId): {
  readonly x: number;
  readonly y: number;
} {
  const hex = getHexDef(hexId);
  const instance = new BoardHex({ q: hex.q, r: hex.r });
  const point = hexToPoint(instance);
  return {
    x: point.x + HEX_RADIUS * 5.2,
    y: point.y + HEX_RADIUS * 1.4,
  };
}

export function getHexPolygonPoints(
  hexId: HexId,
  radius: number = HEX_RADIUS,
): readonly { readonly x: number; readonly y: number }[] {
  const center = getHexPixelCenter(hexId);
  const angles = [0, 1, 2, 3, 4, 5].map((i) => (Math.PI / 180) * (60 * i - 30));
  return angles.map((angle) => ({
    x: center.x + radius * Math.cos(angle),
    y: center.y + radius * Math.sin(angle),
  }));
}
