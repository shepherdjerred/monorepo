// What the phone layout's one search box finds, besides the map's layers.
import type {
  MapSummary,
  MarkerItem,
  MarkerSetSummary,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";
import { isFromOlderMaps } from "#src/engine/older-maps.ts";
import { PLAYER_SET_ID } from "#src/next/layers-panel.tsx";
import { searchLiveMap, type SearchResult } from "#src/worlds/search.ts";
import { getStormWorldName } from "#src/worlds/storm-worlds.ts";

export type Scope =
  | "all"
  | "worlds"
  | "players"
  | "towns"
  | "layers"
  | "view"
  | "share";

export const SCOPES: readonly {
  readonly scope: Scope;
  readonly label: string;
}[] = [
  { scope: "all", label: "All" },
  { scope: "worlds", label: "Worlds" },
  { scope: "players", label: "Players" },
  { scope: "towns", label: "Towns" },
  { scope: "layers", label: "Layers" },
  { scope: "view", label: "View" },
  { scope: "share", label: "Share" },
];

export type MapAction = {
  readonly id: string;
  readonly label: string;
  /** Other words people look for it with. */
  readonly words: string;
  readonly scope: Scope;
  readonly icon: React.ReactNode;
  readonly run: () => void;
};

export type Found =
  | { readonly kind: "world"; readonly map: MapSummary }
  | { readonly kind: "player"; readonly player: OnlinePlayer }
  | {
      readonly kind: "place";
      readonly place: MarkerItem;
      readonly badge: string;
    }
  | { readonly kind: "coordinates"; readonly result: SearchResult }
  | { readonly kind: "action"; readonly action: MapAction };

export type Findable = {
  readonly maps: readonly MapSummary[];
  readonly players: readonly OnlinePlayer[];
  readonly layers: readonly MarkerSetSummary[];
  readonly actions: readonly MapAction[];
  readonly defaultY: number;
};

/** More than this is quicker to narrow down than to scroll through. */
const MOST_PLACES = 30;

export function isTownLayer(layer: MarkerSetSummary): boolean {
  return /(?:^|-)towns$/u.test(layer.id) && !isFromOlderMaps(layer);
}

/** Places from older maps are found only while the map shows them. */
export function isSearchable(layer: MarkerSetSummary): boolean {
  return (
    layer.id !== PLAYER_SET_ID && (layer.visible || !isFromOlderMaps(layer))
  );
}

function onTheMap(result: SearchResult, from: Findable): Found[] {
  if (result.kind === "coords") {
    return [{ kind: "coordinates", result }];
  }
  if (result.kind === "player") {
    const player = from.players.find(({ uuid }) => uuid === result.playerUuid);
    return player === undefined ? [] : [{ kind: "player", player }];
  }
  const place = from.layers
    .find(({ id }) => id === result.markerSetId)
    ?.markers.find(
      ({ id }) => result.id === `marker:${result.markerSetId}:${id}`,
    );
  return place === undefined
    ? []
    : [{ kind: "place", place, badge: result.badge }];
}

/** Everything matching `query`, in the order to show it. */
export function find(query: string, scope: Scope, from: Findable): Found[] {
  const wanted = query.trim().toLowerCase();
  if (wanted === "") {
    return [];
  }
  const has = (text: string) => text.toLowerCase().includes(wanted);
  const inScope = (other: Scope) => scope === "all" || scope === other;

  const layers = from.layers.filter(
    (layer) =>
      isSearchable(layer) &&
      (scope === "all" || (scope === "towns" && isTownLayer(layer))),
  );
  const found = searchLiveMap({
    query,
    players: inScope("players") ? from.players : [],
    markerSets: layers,
    defaultY: from.defaultY,
    limit: MOST_PLACES,
  }).flatMap((result) => onTheMap(result, from));
  const isPlace = ({ kind }: Found) => kind === "place";

  return [
    ...found.filter((entry) => !isPlace(entry)),
    ...from.maps
      .filter(
        ({ id, name }) => inScope("worlds") && has(getStormWorldName(id, name)),
      )
      .map((map): Found => ({ kind: "world", map })),
    ...found.filter((entry) => isPlace(entry)),
    ...from.actions
      .filter(
        (action) =>
          inScope(action.scope) && has(`${action.label} ${action.words}`),
      )
      .map((action): Found => ({ kind: "action", action })),
  ];
}

export type Fact = { readonly label: string; readonly value: string };

/** The plugin describes a town as HTML, with a paragraph for each fact. */
export function readFacts(place: MarkerItem): readonly Fact[] {
  const page = new DOMParser().parseFromString(place.detail ?? "", "text/html");
  return [...page.querySelectorAll("p")].flatMap((paragraph) => {
    const [label, ...rest] = paragraph.textContent.split(":");
    const value = rest.join(":").trim();
    return label === undefined || value === ""
      ? []
      : [{ label: label.trim(), value }];
  });
}
