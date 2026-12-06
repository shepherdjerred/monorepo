import { describe, expect, test } from "vitest";
import type {
  MarkerSetSummary,
  OnlinePlayer,
} from "#src/engine/bluemap-contract.ts";
import {
  cleanMarkerLabel,
  parseCoordinateQuery,
  searchLiveMap,
} from "#src/worlds/search.ts";
import {
  getStormWorldMeta,
  groupStormWorlds,
} from "#src/worlds/storm-worlds.ts";

describe("storm-worlds", () => {
  test("groups known Storm worlds into Survival, Dimensions, and Creative in canonical order", () => {
    const sections = groupStormWorlds([
      { id: "creative", name: "Creative" },
      { id: "world_the_end", name: "End" },
      { id: "world", name: "Spawn" },
      { id: "frontier", name: "Frontier" },
      { id: "world_nether", name: "Nether" },
      { id: "map2", name: "Map 2" },
      { id: "skylands", name: "Skylands" },
    ]);

    expect(sections.map((s) => s.group)).toEqual([
      "Survival",
      "Dimensions",
      "Creative",
    ]);
    expect(sections[0]?.worlds.map((w) => w.map.id)).toEqual([
      "frontier",
      "world",
      "map2",
      "skylands",
    ]);
    expect(sections[0]?.worlds[0]?.meta.label).toBe("2026 Map");
    expect(sections[0]?.worlds[1]?.meta.label).toBe("2015 Map (/spawn)");
    expect(sections[1]?.worlds.map((w) => w.map.id)).toEqual([
      "world_nether",
      "world_the_end",
    ]);
    expect(sections[2]?.worlds.map((w) => w.map.id)).toEqual(["creative"]);
  });

  test("places unknown future world IDs into Other Worlds automatically", () => {
    const sections = groupStormWorlds([
      { id: "frontier", name: "Frontier" },
      { id: "event_arena_2027", name: "Winter Arena" },
    ]);

    expect(sections.map((s) => s.group)).toEqual(["Survival", "Other Worlds"]);
    expect(sections[1]?.worlds[0]?.meta).toEqual({
      id: "event_arena_2027",
      group: "Other Worlds",
      label: "Winter Arena",
      description: "World map",
      order: 1000,
    });
    expect(getStormWorldMeta("custom_world").label).toBe("custom_world");
  });
});

describe("coordinate & unified search", () => {
  test("parses x z, x, z, x y z, and labeled coordinates", () => {
    expect(parseCoordinateQuery("68 66")).toEqual({
      x: 68,
      y: 65,
      z: 66,
      hasExplicitY: false,
    });
    expect(parseCoordinateQuery("-120, 450")).toEqual({
      x: -120,
      y: 65,
      z: 450,
      hasExplicitY: false,
    });
    expect(parseCoordinateQuery("10 72 -45")).toEqual({
      x: 10,
      y: 72,
      z: -45,
      hasExplicitY: true,
    });
    expect(parseCoordinateQuery("x:-42 z:99")).toEqual({
      x: -42,
      y: 65,
      z: 99,
      hasExplicitY: false,
    });
    expect(parseCoordinateQuery("Spawn Town")).toBeNull();
  });

  test("searches coordinates, players, and markers cleanly", () => {
    const players: OnlinePlayer[] = [
      {
        uuid: "u-1",
        name: "XiguaJerred",
        foreign: false,
        mapId: "world",
        position: { x: 68, y: 69, z: 66 },
        headUrl: "",
      },
    ];
    const markerSets: MarkerSetSummary[] = [
      {
        id: "towns",
        label: "Towns",
        visible: true,
        toggleable: true,
        count: 1,
        markers: [
          {
            id: "t-1",
            setId: "towns",
            label: "<b>Spawn Town</b>",
            position: { x: 68, y: 69, z: 66 },
            listed: true,
          },
        ],
      },
    ];

    expect(cleanMarkerLabel("<b>Spawn   Town</b>")).toBe("Spawn Town");

    const coordHits = searchLiveMap({
      query: "-120, 450",
      players,
      markerSets,
    });
    expect(coordHits[0]).toMatchObject({
      kind: "coords",
      x: -120,
      z: 450,
    });

    const playerHits = searchLiveMap({
      query: "xigua",
      players,
      markerSets,
    });
    expect(playerHits[0]).toMatchObject({
      kind: "player",
      label: "XiguaJerred",
    });

    const markerHits = searchLiveMap({
      query: "spawn",
      players,
      markerSets,
    });
    expect(markerHits[0]).toMatchObject({
      kind: "marker",
      badge: "Town",
      label: "Spawn Town",
    });
  });
});
