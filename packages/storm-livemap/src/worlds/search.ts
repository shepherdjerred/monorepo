import type {
  MarkerSetSummary,
  OnlinePlayer,
} from "#src/engine/livemap-contract.ts";

export type SearchResult =
  | {
      readonly id: string;
      readonly kind: "coords";
      readonly badge: "Coords";
      readonly label: string;
      readonly subtitle: string;
      readonly x: number;
      readonly y: number;
      readonly z: number;
    }
  | {
      readonly id: string;
      readonly kind: "player";
      readonly badge: "Player";
      readonly label: string;
      readonly subtitle: string;
      readonly playerUuid: string;
      readonly x: number;
      readonly y: number;
      readonly z: number;
    }
  | {
      readonly id: string;
      readonly kind: "marker";
      readonly badge: string;
      readonly label: string;
      readonly subtitle: string;
      readonly markerSetId: string;
      readonly x: number;
      readonly y: number;
      readonly z: number;
    };

export type ParsedCoordinates = {
  readonly x: number;
  readonly y: number;
  readonly z: number;
  readonly hasExplicitY: boolean;
};

const COORD_TWO_RE = /^\s*(-?\d+)(?:\s*,\s*|\s+)(-?\d+)\s*$/u;
const COORD_THREE_RE =
  /^\s*(-?\d+)(?:\s*,\s*|\s+)(-?\d+)(?:\s*,\s*|\s+)(-?\d+)\s*$/u;
const LABELED_COORD_RE =
  /^\s*x\s*(?:[:=]\s*)?(-?\d+)(?:\s*(?:,\s*)?y\s*(?:[:=]\s*)?(-?\d+))?\s*(?:,\s*)?z\s*(?:[:=]\s*)?(-?\d+)\s*$/iu;

function parseLabeledCoordinates(
  trimmed: string,
  defaultY: number,
): ParsedCoordinates | null {
  const labeled = LABELED_COORD_RE.exec(trimmed);
  if (labeled === null) {
    return null;
  }
  const x = Number(labeled[1]);
  const yRaw = labeled[2];
  const z = Number(labeled[3]);
  if (!Number.isFinite(x) || !Number.isFinite(z)) {
    return null;
  }
  return {
    x,
    y: yRaw === undefined ? defaultY : Number(yRaw),
    z,
    hasExplicitY: yRaw !== undefined,
  };
}

function parseNumericCoordinates(
  trimmed: string,
  defaultY: number,
): ParsedCoordinates | null {
  const three = COORD_THREE_RE.exec(trimmed);
  if (three !== null) {
    const x = Number(three[1]);
    const y = Number(three[2]);
    const z = Number(three[3]);
    if (Number.isFinite(x) && Number.isFinite(y) && Number.isFinite(z)) {
      return { x, y, z, hasExplicitY: true };
    }
  }
  const two = COORD_TWO_RE.exec(trimmed);
  if (two !== null) {
    const x = Number(two[1]);
    const z = Number(two[2]);
    if (Number.isFinite(x) && Number.isFinite(z)) {
      return { x, y: defaultY, z, hasExplicitY: false };
    }
  }
  return null;
}

export function parseCoordinateQuery(
  rawQuery: string,
  defaultY = 65,
): ParsedCoordinates | null {
  const trimmed = rawQuery.trim();
  return trimmed === ""
    ? null
    : (parseLabeledCoordinates(trimmed, defaultY) ??
        parseNumericCoordinates(trimmed, defaultY));
}

export function cleanMarkerLabel(label: string): string {
  return label
    .replaceAll(/<[^>]+>/gu, "")
    .replaceAll(/\s+/gu, " ")
    .trim();
}

const LONGEST_BADGE = 14;

function markerSetBadge(setLabel: string, setId: string): string {
  const lower = `${setLabel} ${setId}`.toLowerCase();
  if (lower.includes("town")) {
    return "Town";
  }
  if (lower.includes("plot")) {
    return "Plot";
  }
  if (lower.includes("camp")) {
    return "Camp";
  }
  if (lower.includes("grave")) {
    return "Grave";
  }
  if (lower.includes("border")) {
    return "Border";
  }
  // A longer label ends at a whole word.
  const short =
    setLabel.length > LONGEST_BADGE
      ? setLabel.slice(0, LONGEST_BADGE + 1).replace(/\s+\S*$/u, "")
      : setLabel;
  return short.slice(0, LONGEST_BADGE) || "Marker";
}

function collectPlayerMatches(
  players: readonly OnlinePlayer[],
  lowerQuery: string,
  remaining: number,
): SearchResult[] {
  const hits: SearchResult[] = [];
  for (const player of players) {
    if (hits.length >= remaining) {
      break;
    }
    if (player.name.toLowerCase().includes(lowerQuery)) {
      hits.push({
        id: `player:${player.uuid}`,
        kind: "player",
        badge: "Player",
        label: player.name,
        subtitle: player.foreign ? "Online in another world" : "Online here",
        playerUuid: player.uuid,
        x: Math.round(player.position.x),
        y: Math.round(player.position.y),
        z: Math.round(player.position.z),
      });
    }
  }
  return hits;
}

function collectMarkerMatches(
  markerSets: readonly MarkerSetSummary[],
  lowerQuery: string,
  remaining: number,
): SearchResult[] {
  const hits: SearchResult[] = [];
  for (const set of markerSets) {
    const badge = markerSetBadge(set.label, set.id);
    for (const marker of set.markers) {
      if (hits.length >= remaining) {
        return hits;
      }
      const clean = cleanMarkerLabel(marker.label);
      if (clean.toLowerCase().includes(lowerQuery)) {
        hits.push({
          id: `marker:${set.id}:${marker.id}`,
          kind: "marker",
          badge,
          label: clean,
          subtitle: set.label,
          markerSetId: set.id,
          x: Math.round(marker.position.x),
          y: Math.round(marker.position.y),
          z: Math.round(marker.position.z),
        });
      }
    }
  }
  return hits;
}

export function searchLiveMap(input: {
  readonly query: string;
  readonly players: readonly OnlinePlayer[];
  readonly markerSets: readonly MarkerSetSummary[];
  readonly defaultY?: number;
  readonly limit?: number;
}): readonly SearchResult[] {
  const trimmed = input.query.trim();
  if (trimmed === "") {
    return [];
  }

  const limit = input.limit ?? 8;
  const results: SearchResult[] = [];
  const lower = trimmed.toLowerCase();

  const coords = parseCoordinateQuery(trimmed, input.defaultY ?? 65);
  if (coords !== null) {
    results.push({
      id: `coords:${String(coords.x)}:${String(coords.y)}:${String(coords.z)}`,
      kind: "coords",
      badge: "Coords",
      label: coords.hasExplicitY
        ? `Jump to X ${String(coords.x)}, Y ${String(coords.y)}, Z ${String(coords.z)}`
        : `Jump to X ${String(coords.x)}, Z ${String(coords.z)}`,
      subtitle: "Fly camera to coordinates",
      x: coords.x,
      y: coords.y,
      z: coords.z,
    });
  }

  results.push(
    ...collectPlayerMatches(input.players, lower, limit - results.length),
  );
  results.push(
    ...collectMarkerMatches(input.markerSets, lower, limit - results.length),
  );

  return results;
}
