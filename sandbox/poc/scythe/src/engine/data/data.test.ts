import { describe, expect, it } from "vitest";
import {
  BOARD_HEXES,
  BOARD_HEX_BY_ID,
  FACTORY_HEX_ID,
  INITIAL_ENCOUNTER_HEX_IDS,
  LAKE_HEX_IDS,
  TUNNEL_HEX_IDS,
  getHexPixelCenter,
  getHexPolygonPoints,
  isRiverBetween,
} from "#engine/data/board.ts";
import { COMBAT_CARDS } from "#engine/data/combat-cards.ts";
import { ENCOUNTER_CARDS } from "#engine/data/encounters.ts";
import { FACTORY_CARDS } from "#engine/data/factory-cards.ts";
import { BASE_FACTION_IDS, FACTIONS } from "#engine/data/factions.ts";
import { OBJECTIVE_CARDS } from "#engine/data/objectives.ts";
import { BASE_PLAYER_MAT_IDS, PLAYER_MATS } from "#engine/data/player-mats.ts";
import { BASE_STRUCTURE_BONUS_IDS } from "#engine/data/structure-bonuses.ts";
import type { EdgeDir } from "#engine/types/state.ts";

const EDGE_DIRS: readonly EdgeDir[] = ["NW", "W", "SW", "NE", "E", "SE"];

const OPPOSITE: Readonly<Record<EdgeDir, EdgeDir>> = {
  NW: "SE",
  W: "E",
  SW: "NE",
  NE: "SW",
  E: "W",
  SE: "NW",
};

describe("base-game data tables", () => {
  it("encodes exact 52-hex base board with symmetric neighbors and rivers", () => {
    expect(BOARD_HEXES).toHaveLength(52);
    expect(TUNNEL_HEX_IDS).toHaveLength(6);
    expect(INITIAL_ENCOUNTER_HEX_IDS).toHaveLength(11);
    expect(LAKE_HEX_IDS).toHaveLength(7);
    expect(BOARD_HEX_BY_ID[FACTORY_HEX_ID]?.terrain).toBe("factory");

    const homeBases = BOARD_HEXES.filter((h) => h.terrain === "home");
    expect(homeBases).toHaveLength(5);

    for (const hex of BOARD_HEXES) {
      const center = getHexPixelCenter(hex.id);
      expect(Number.isFinite(center.x)).toBe(true);
      expect(Number.isFinite(center.y)).toBe(true);
      expect(getHexPolygonPoints(hex.id)).toHaveLength(6);

      for (const dir of EDGE_DIRS) {
        const nbId = hex.neighbors[dir];
        if (nbId === undefined) continue;
        const nb = BOARD_HEX_BY_ID[nbId];
        expect(nb).toBeDefined();
        expect(nb?.neighbors[OPPOSITE[dir]]).toBe(hex.id);
        expect(isRiverBetween(hex.id, nbId)).toBe(isRiverBetween(nbId, hex.id));
      }
    }
  });

  it("encodes all 5 factions and 5 player mats with valid starting territories", () => {
    expect(BASE_FACTION_IDS).toHaveLength(5);
    expect(BASE_PLAYER_MAT_IDS).toHaveLength(5);

    for (const factionId of BASE_FACTION_IDS) {
      const f = FACTIONS[factionId];
      expect(BOARD_HEX_BY_ID[f.homeBaseHexId]?.homeFaction).toBe(factionId);
      for (const workerHexId of f.startingWorkerHexIds) {
        const h = BOARD_HEX_BY_ID[workerHexId];
        expect(h).toBeDefined();
        expect(h?.terrain).not.toBe("lake");
        expect(h?.terrain).not.toBe("home");
        expect(h?.startsWithEncounter).toBe(false);
        expect(isRiverBetween(f.homeBaseHexId, workerHexId)).toBe(false);
      }
    }

    for (const matId of BASE_PLAYER_MAT_IDS) {
      const mat = PLAYER_MATS[matId];
      expect(mat.sections).toHaveLength(4);
      const totalUpgrades = mat.sections.reduce(
        (acc, s) => acc + s.bottom.maxUpgrades,
        0,
      );
      expect(totalUpgrades).toBe(6);
    }
  });

  it("encodes exact base-game deck sizes (42 combat, 28 encounters, 23 objectives, 18 factory, 6 bonuses)", () => {
    expect(COMBAT_CARDS).toHaveLength(42);
    expect(COMBAT_CARDS.filter((c) => c.power === 2)).toHaveLength(16);
    expect(COMBAT_CARDS.filter((c) => c.power === 3)).toHaveLength(12);
    expect(COMBAT_CARDS.filter((c) => c.power === 4)).toHaveLength(8);
    expect(COMBAT_CARDS.filter((c) => c.power === 5)).toHaveLength(6);

    expect(ENCOUNTER_CARDS).toHaveLength(28);
    expect(OBJECTIVE_CARDS).toHaveLength(23);
    expect(FACTORY_CARDS).toHaveLength(18);
    expect(BASE_STRUCTURE_BONUS_IDS).toHaveLength(6);
  });
});
