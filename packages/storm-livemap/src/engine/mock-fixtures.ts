import type {
  MapSummary,
  MarkerSetSummary,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";

export const DEFAULT_MOCK_MAPS: readonly MapSummary[] = [
  {
    id: "frontier",
    name: "Frontier",
    sorting: 1,
    startPos: { x: 0, y: 65, z: 0 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: true,
  },
  {
    id: "world",
    name: "Hearthland (/spawn)",
    sorting: 2,
    startPos: { x: 68, y: 69, z: 66 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: true,
  },
  {
    id: "map2",
    name: "Farreach",
    sorting: 3,
    startPos: { x: 0, y: 66, z: 0 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: true,
  },
  {
    id: "skylands",
    name: "Skylands",
    sorting: 4,
    startPos: { x: 0, y: 96, z: 0 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: true,
  },
  {
    id: "world_nether",
    name: "Nether",
    sorting: 5,
    startPos: { x: 0, y: 64, z: 0 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: true,
  },
  {
    id: "world_the_end",
    name: "The End",
    sorting: 6,
    startPos: { x: 0, y: 64, z: 0 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: true,
  },
  {
    id: "creative",
    name: "Creative",
    sorting: 7,
    startPos: { x: 0, y: 65, z: 0 },
    perspectiveView: true,
    flatView: true,
    freeFlightView: false,
  },
];

export const DEFAULT_MOCK_PLAYERS: readonly OnlinePlayer[] = [
  {
    uuid: "11111111-1111-4111-8111-111111111111",
    name: "MossyOtter",
    foreign: false,
    mapId: "world",
    position: { x: 68, y: 69, z: 66 },
    headUrl: "",
  },
  {
    uuid: "22222222-2222-4222-8222-222222222222",
    name: "AlexBuilder",
    foreign: true,
    mapId: "frontier",
    position: { x: 210, y: 68, z: -140 },
    headUrl: "",
  },
];

/** Stands in for the other worlds' players files. */
export async function readMockPlayersIn(
  mapId: string,
): Promise<readonly string[]> {
  await Promise.resolve();
  return DEFAULT_MOCK_PLAYERS.filter((player) => player.mapId === mapId).map(
    ({ uuid }) => uuid,
  );
}

/** A layer from the older maps, which the new design starts with off. */
function oldLayer(
  kind: string,
  label: string,
  places: readonly (readonly [name: string, x: number, z: number])[],
): MarkerSetSummary {
  const id = `thestorm-old-${kind}`;
  return {
    id,
    label,
    visible: false,
    toggleable: true,
    count: places.length,
    markers: places.map(([name, x, z]) => ({
      id: `${kind}-${name}`,
      setId: id,
      label: name,
      position: { x, y: 65, z },
      listed: true,
    })),
  };
}

export function createDefaultMarkerSets(mapId: string): MarkerSetSummary[] {
  if (mapId === "creative") {
    return [
      {
        id: "plots",
        label: "Creative Plots",
        visible: true,
        toggleable: true,
        count: 2,
        markers: [
          {
            id: "plot-plaza",
            setId: "plots",
            label: "Creative Plaza",
            position: { x: 0, y: 65, z: 0 },
            listed: true,
          },
          {
            id: "plot-north",
            setId: "plots",
            label: "North Gallery Plot",
            position: { x: 42, y: 65, z: -36 },
            listed: true,
          },
        ],
      },
    ];
  }
  if (mapId === "frontier") {
    return [
      {
        id: "camps",
        label: "Camps",
        visible: true,
        toggleable: true,
        count: 2,
        markers: [
          {
            id: "camp-spawn",
            setId: "camps",
            label: "Frontier Spawn",
            position: { x: 0, y: 65, z: 0 },
            listed: true,
          },
          {
            id: "camp-east",
            setId: "camps",
            label: "East Outpost Camp",
            position: { x: 210, y: 68, z: -140 },
            listed: true,
          },
        ],
      },
      {
        id: "graves",
        label: "Active Graves",
        visible: true,
        toggleable: true,
        count: 1,
        markers: [
          {
            id: "grave-1",
            setId: "graves",
            label: "Lost Explorer Grave",
            position: { x: -85, y: 63, z: 112 },
            listed: true,
          },
        ],
      },
    ];
  }
  return [
    {
      id: "towns",
      label: "Towns",
      visible: true,
      toggleable: true,
      count: 3,
      markers: [
        {
          id: "town-spawn",
          setId: "towns",
          label: "Spawn",
          position: { x: 68, y: 69, z: 66 },
          listed: true,
        },
        {
          id: "town-colosseum",
          setId: "towns",
          label: "Colosseum",
          detail:
            "<strong>Colosseum</strong><p>Mayor: MossyOtter</p><p>Residents: PixelHeron, TinCanTom</p>",
          position: { x: -120, y: 70, z: 185 },
          listed: true,
        },
        {
          id: "town-north",
          setId: "towns",
          label: "Northern Settlement",
          detail:
            "<strong>Northern Settlement</strong><p>Mayor: AlexBuilder</p><p>Residents: None</p>",
          position: { x: -38, y: 72, z: -240 },
          listed: true,
        },
      ],
    },
    {
      id: "thestorm-border",
      label: "World border",
      visible: true,
      toggleable: true,
      count: 1,
      markers: [
        {
          id: "border-ring",
          setId: "thestorm-border",
          label: "World border",
          position: { x: 0, y: 65, z: 0 },
          listed: false,
        },
      ],
    },
    oldLayer("towns", "Old towns", [["Oldharbour", 310, -95]]),
    oldLayer("heritage", "Old heritage sites", [
      ["Old Lighthouse", 402, 77],
      ["Colossal Arch", -260, 148],
    ]),
    oldLayer("stargates", "Old Stargates", [["Ruins", -45, 330]]),
  ];
}
