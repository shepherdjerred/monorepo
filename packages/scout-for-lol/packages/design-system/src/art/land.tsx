import { ArtSvg, Line, type ArtProps, type SceneLayout } from "./art-svg.tsx";
import { StarMark } from "./compass-star.tsx";
import { contourPath, sampleLand, type Peak } from "./contour-lines.ts";

const WIDTH = 1064;
const HEIGHT = 340;
const FIT: Record<SceneLayout, string> = {
  side: "xMaxYMid slice",
  centre: "xMidYMid slice",
};

export type ArtPlace = {
  id: string;
  /** How much is here, against the others: games, results, how sure. */
  value: number;
  /** Scout found it: a star at the top and a highlighted line around it. */
  found?: boolean;
  /**
   * Rises high enough for the highlighted line, with no star. That colour
   * otherwise means "you" and Scout's own star, so this is only for the public
   * page header's approved art. Do not use it for data.
   */
  crest?: boolean;
};

/** Past the highlighted line, without reaching a found place's height. */
const CREST_HEIGHT = 0.95;

const LAND: Record<
  SceneLayout,
  readonly (readonly [number, number, number])[]
> = {
  side: [
    [860, 150, 130],
    [690, 320, 110],
    [1010, 350, 110],
    [645, 80, 86],
    [1040, 60, 80],
    [780, 20, 70],
  ],
  centre: [
    [968, 74, 112],
    [96, 80, 112],
    [225, 318, 112],
    [890, 322, 120],
    [720, -40, 100],
    [420, 384, 100],
  ],
};

const LEVELS = Array.from({ length: 14 }, (_, index) => 0.1 + 0.075 * index);
const FOUND_LEVEL = 10;

/** The land for a set of places: the biggest gets the best spot. */
export function placePeaks(
  places: readonly ArtPlace[],
  layout: SceneLayout,
): readonly (Peak & { readonly id: string; readonly found: boolean })[] {
  const spots = LAND[layout];
  const shown = places
    .toSorted(
      (a, b) =>
        Number(b.found === true) - Number(a.found === true) ||
        b.value - a.value,
    )
    .slice(0, spots.length);
  const most = Math.max(...shown.map((place) => place.value), 0);
  return shown.flatMap((place, index) => {
    const spot = spots[index];
    if (spot === undefined) return [];
    const size = most === 0 ? 0 : Math.max(0, place.value) / most;
    return [
      {
        id: place.id,
        found: place.found === true,
        x: spot[0],
        y: spot[1],
        spread: spot[2],
        // A found place always rises past the line that circles it.
        height:
          place.found === true
            ? 1.2
            : place.crest === true
              ? CREST_HEIGHT
              : 0.36 + 0.32 * size,
      },
    ];
  });
}

export type ContourMapProps = ArtProps & {
  layout?: SceneLayout;
  /** Places on the map. None leaves open country: nothing was found. */
  places?: readonly ArtPlace[];
};

const OPEN_COUNTRY: Record<SceneLayout, readonly Peak[]> = {
  side: [
    { x: 900, y: 90, height: 0.52, spread: 170 },
    { x: 690, y: 340, height: 0.42, spread: 130 },
  ],
  centre: [
    { x: 150, y: 94, height: 0.6, spread: 150 },
    { x: 940, y: 262, height: 0.6, spread: 150 },
    { x: 880, y: 14, height: 0.4, spread: 110 },
    { x: 200, y: 350, height: 0.4, spread: 120 },
    { x: 610, y: -30, height: 0.4, spread: 110 },
    { x: 450, y: 380, height: 0.42, spread: 116 },
  ],
};

/**
 * Low rises above and below centred words. The other rises sit out at the
 * sides, where a phone never shows them, so these are always on the map.
 */
const NEAR_WORDS: Record<SceneLayout, readonly Peak[]> = {
  side: [],
  centre: [
    { x: 436, y: -8, height: 0.62, spread: 104 },
    { x: 640, y: 352, height: 0.62, spread: 104 },
  ],
};

/** Land seen from above: a question to explore, or a search with no result. */
export function ContourMap({
  places = [],
  layout = "side",
  ...props
}: ContourMapProps) {
  const peaks = placePeaks(places, layout);
  const land = sampleLand(
    peaks.length === 0
      ? OPEN_COUNTRY[layout]
      : [...peaks, ...NEAR_WORDS[layout]],
    { width: WIDTH, height: HEIGHT },
  );
  const found = peaks.filter((peak) => peak.found);
  return (
    <ArtSvg {...props} box={[WIDTH, HEIGHT]} size="fill" fit={FIT[layout]}>
      {LEVELS.map((level, index) => (
        <Line
          key={level}
          d={contourPath(land, level)}
          width={
            index === FOUND_LEVEL && found.length > 0
              ? 2.6
              : index % 4 === 0
                ? 2
                : 1.2
          }
          tone={0.24 + (0.36 * index) / LEVELS.length}
          you={found.length > 0 && index === FOUND_LEVEL}
        />
      ))}
      {found.map((peak) => (
        <StarMark key={peak.id} orbit={{ x: peak.x, y: peak.y, r: 19 }} />
      ))}
    </ArtSvg>
  );
}
