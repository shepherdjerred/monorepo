import { BOARD_HEX_BY_ID } from "#engine/data/board.ts";
import { FACTIONS } from "#engine/data/factions.ts";
import type { HexId, TerrainId } from "#engine/types/state.ts";

const TERRAIN_TITLES: Readonly<Record<TerrainId, string>> = {
  farm: "Farm",
  forest: "Forest",
  mountain: "Mountain",
  tundra: "Tundra",
  village: "Village",
  lake: "Lake",
  factory: "The Factory",
  home: "Home Base",
};

const TERRAIN_YIELDS: Readonly<Record<TerrainId, string>> = {
  farm: "+1 Food",
  forest: "+1 Wood",
  mountain: "+1 Metal",
  tundra: "+1 Oil",
  village: "+1 Worker",
  lake: "Mech Crossing",
  factory: "Factory Card",
  home: "Home Base",
};

/**
 * Converts an internal hex ID like `hex_5_4` into a readable board coordinate (`F5`).
 */
export function formatHexCoord(hexId: HexId): string {
  const def = BOARD_HEX_BY_ID[hexId];
  if (def === undefined) {
    return hexId;
  }
  const colLetter = String.fromCodePoint(65 + def.x);
  return `${colLetter}${String(def.y + 1)}`;
}

/**
 * Formats a hex ID as a board-game-friendly location label (e.g. `Tundra · F5`, `The Factory · D5`).
 */
export function formatHexLabel(hexId: HexId): string {
  const def = BOARD_HEX_BY_ID[hexId];
  if (def === undefined) {
    return hexId;
  }
  if (def.terrain === "home" && def.homeFaction !== null) {
    return `${FACTIONS[def.homeFaction].name.replace("Republic of ", "").replace(" Empire", "").replace(" Khanate", "").replace(" Union", "").replace(" Kingdoms", "")} Base`;
  }
  const coord = formatHexCoord(hexId);
  if (def.terrain === "factory") {
    return `The Factory (${coord})`;
  }
  const base = TERRAIN_TITLES[def.terrain];
  return def.isTunnel ? `${base} Tunnel (${coord})` : `${base} (${coord})`;
}

/**
 * Concise short label for tight pills and action bars (e.g. `Village G4` or `Factory`).
 */
export function formatHexShort(hexId: HexId): string {
  const def = BOARD_HEX_BY_ID[hexId];
  if (def === undefined) {
    return hexId;
  }
  if (def.terrain === "home" && def.homeFaction !== null) {
    const shortFaction = FACTIONS[def.homeFaction].id;
    return `${shortFaction.charAt(0).toUpperCase()}${shortFaction.slice(1)} Home`;
  }
  if (def.terrain === "factory") {
    return "Factory";
  }
  const suffix = def.isTunnel ? " · T" : "";
  return `${TERRAIN_TITLES[def.terrain]} ${formatHexCoord(hexId)}${suffix}`;
}

/**
 * Human-readable Produce yield / terrain rule text for tooltip & picker badges.
 */
export function getTerrainYieldLabel(terrain: TerrainId): string {
  return TERRAIN_YIELDS[terrain];
}
