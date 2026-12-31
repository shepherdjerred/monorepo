import type { ReactNode } from "react";
import {
  ArtSvg,
  Line,
  artTone,
  type ArtProps,
  type SceneLayout,
} from "./art-svg.tsx";
import { StarMark } from "./compass-star.tsx";
import {
  arcPath,
  pointAt,
  seededRandom,
  smoothPath,
  tickPath,
  type Orbit,
  type Point,
} from "./geometry.ts";
import { keepWithYou } from "./people.ts";
import type { ArtPerson } from "./rings.tsx";

/** Everything in a sky is drawn around its hub, which art.css places. */
const HUB = { x: 0, y: 0 };

type SceneProps = ArtProps & { layout?: SceneLayout };

/**
 * A sky is not stretched to its panel. It keeps its size, and the panel shows
 * as much as fits, so a tall panel can't push a ring under the words.
 */
function Sky({
  layout,
  children,
  ...props
}: SceneProps & { children: ReactNode }) {
  return (
    <ArtSvg {...props} size="fill">
      <g className="scout-art-hub" data-layout={layout}>
        {children}
      </g>
    </ArtSvg>
  );
}

type Trail = {
  readonly orbit: Orbit;
  readonly from: number;
  readonly to: number;
};

/**
 * Faint arcs filling the sky: scenery, the same for everyone with a seed. It
 * stays off the orbits people use, so no trail is drawn double.
 */
function Scenery({
  inner,
  seed,
  people,
}: {
  inner: number;
  seed: string;
  people: readonly Trail[];
}) {
  const random = seededRandom(`sky:${seed}`);
  const between = (low: number, high: number) => low + random() * (high - low);
  const trails: { d: string; width: number; tone: number; r: number }[] = [];
  for (let r = inner; r < 600; r += between(8, 15)) {
    for (let arc = 0; arc < 2; arc += 1) {
      const from = random();
      trails.push({
        r,
        d: arcPath({ ...HUB, r }, from, from + between(0.05, 0.22)),
        width: Number(between(1, 1.9).toFixed(1)),
        tone: between(artTone.sceneryLeast, artTone.sceneryMost),
      });
    }
  }
  return trails
    .filter(({ r }) => people.every((trail) => Math.abs(trail.orbit.r - r) > 4))
    .map(({ d, width, tone }) => (
      <Line key={d} d={d} width={width} tone={tone} />
    ));
}

/**
 * Where people's own trails go, in order. Each is a radius past the hub and the
 * turn the trail ends on. They are spread so that any few of them look placed,
 * clear of the words, and some of them show in a narrow frame.
 */
const PLACES: Record<SceneLayout, readonly (readonly [number, number])[]> = {
  side: [
    [66, 0.58],
    [112, 0.86],
    [152, 0.67],
    [212, 0.24],
    [186, 0.14],
    [92, 0.3],
    [172, 0.42],
    [134, 0.1],
    [232, 0.6],
    [78, 0.98],
    [198, 0.8],
    [124, 0.47],
    [252, 0.33],
    [162, 0.95],
    [102, 0.68],
    [222, 0.07],
  ],
  centre: [
    [158, 0.93],
    [340, 0.3],
    [166, 0.56],
    [388, 0.8],
    [300, 0.74],
    [436, 0.27],
    [176, 0.13],
    [320, 0.21],
    [470, 0.7],
    [184, 0.44],
    [408, 0.33],
    [360, 0.68],
    [452, 0.22],
    [284, 0.29],
    [424, 0.77],
    [492, 0.24],
  ],
};

/** The most people a sky shows, and the most trails one of them can leave. */
const MOST_IN_SKY = 24;
const MOST_TRAILS = 5;

type OwnedTrail = Trail & { readonly id: string; readonly you: boolean };

/**
 * One to five trails for each person who has a value, more for more. You are
 * placed first, so your trails have the clearest spots. Around a ring those are
 * the nearest ones outside it, which even a narrow panel shows.
 */
export function peopleTrails(
  people: readonly ArtPerson[],
  layout: SceneLayout,
  ring = false,
): readonly OwnedTrail[] {
  const shown = keepWithYou(people, MOST_IN_SKY).filter(
    (person) => person.value > 0,
  );
  const most = Math.max(1, ...shown.map((person) => person.value));
  const owners = shown
    .toSorted((a, b) => Number(b.you === true) - Number(a.you === true))
    .flatMap((person) =>
      Array.from(
        { length: Math.ceil((person.value / most) * MOST_TRAILS) },
        (_, index) => ({ person, index }),
      ),
    );
  const places = ring
    ? PLACES[layout]
        .filter(([radius]) => radius >= roomAtHub(layout, ring))
        .toSorted(([a], [b]) => a - b)
    : PLACES[layout];
  return owners.map(({ person, index }, slot) => {
    const random = seededRandom(`${person.id}:${String(index)}`);
    const place = places[slot % places.length] ?? [120, 0];
    const lap = Math.floor(slot / places.length);
    const long = person.you === true ? 0.04 : 0;
    const to = place[1] + lap * 0.38 + (random() - 0.5) * 0.04;
    return {
      id: `${person.id}:${String(index)}`,
      you: person.you === true,
      orbit: { ...HUB, r: place[0] + lap * 5.5 },
      from: to - 0.1 - long - random() * 0.09,
      to,
    };
  });
}

function Trails({ trails }: { trails: readonly OwnedTrail[] }) {
  return trails.map((trail) => (
    <Line
      key={trail.id}
      d={arcPath(trail.orbit, trail.from, trail.to)}
      width={trail.you ? 3.2 : 2.4}
      tone={0.68}
      you={trail.you}
    />
  ));
}

/**
 * How far from the hub trails begin. A ring is 144 across its radius. Around
 * the centre, trails start as close to it as they can: a phone shows no more.
 */
function roomAtHub(layout: SceneLayout, ring: boolean): number {
  if (layout === "centre") return 150;
  return ring ? 168 : 52;
}

export type StarTrailsProps = SceneProps & {
  /** Who is in the sky. Nobody leaves it faint. */
  people?: readonly ArtPerson[];
  /** Wins to mark with a star, on the first trails drawn. */
  wins?: number;
  /** A ring to put at the hub instead of the star. Give it `size="fill"`. */
  centre?: ReactNode;
  /** Picks the sky. The same word is always the same sky. */
  seed?: string;
};

/**
 * People as star trails, turning around Scout. Yours are the highlighted ones.
 * With `wins` it marks a win; with `centre` it is the setting for a ring.
 */
export function StarTrails({
  people = [],
  wins = 0,
  centre,
  layout = "side",
  seed = "scout",
  ...props
}: StarTrailsProps) {
  const ring = centre !== undefined;
  const trails = peopleTrails(people, layout, ring);
  const starred = trails.slice(0, Math.max(0, Math.floor(wins)));
  return (
    <Sky {...props} layout={layout}>
      <Scenery inner={roomAtHub(layout, ring)} seed={seed} people={trails} />
      <Trails trails={trails} />
      {starred.map((trail) => (
        <StarMark
          key={trail.id}
          orbit={{ ...pointAt(trail.orbit, trail.to), r: 13 }}
        />
      ))}
      {centre === undefined ? (
        layout === "side" && <StarMark orbit={{ ...HUB, r: 25 }} />
      ) : (
        <svg x={-144} y={-144} width={288} height={288}>
          {centre}
        </svg>
      )}
    </Sky>
  );
}

/** A quiet clock with nothing on it: nobody is playing, nothing is due. */
export function QuietRings({ layout = "centre", ...props }: SceneProps) {
  const first = layout === "centre" ? 150 : 40;
  const dial = { ...HUB, r: first + 88 };
  const marks = Array.from({ length: 120 }, (_, index) => index / 120);
  const major = marks.filter((_, index) => index % 6 === 0);
  return (
    <Sky {...props} layout={layout}>
      {Array.from({ length: 11 }, (_, index) => first + index * 44).map((r) => (
        <Line key={r} d={arcPath({ ...HUB, r }, 0, 1)} width={1.3} tone={0.3} />
      ))}
      <Line d={tickPath(dial, 6, marks)} width={1} tone={0.5} cap="butt" />
      <Line d={tickPath(dial, 12, major)} width={1.8} tone={0.5} cap="butt" />
      {layout === "side" ? <StarMark orbit={{ ...HUB, r: 20 }} quiet /> : null}
    </Sky>
  );
}

const LAND_LINES = 18;

/**
 * Lines of land from the horizon down, measured from the hub across and from
 * the bottom edge up. The gap under each line is never less
 * than nothing, so they bunch and open but never cross.
 */
function landLines(): readonly (readonly Point[])[] {
  const columns = Array.from({ length: 29 }, (_, index) => index * 36 - 560);
  let line: readonly Point[] = columns.map((x) => ({
    x,
    y:
      7 * Math.sin(x / 130 + 0.2) -
      108 +
      30 * Math.exp(-(((x + 520) / 140) ** 2)),
  }));
  const lines = [line];
  for (let index = 1; index <= LAND_LINES; index += 1) {
    line = line.map(({ x, y }) => ({
      x,
      y: y + 5.2 + 5 * (1 - Math.cos((x - 40) / 112 + index * 0.05)),
    }));
    lines.push(line);
  }
  return lines;
}

export type SkyOverLandProps = ArtProps &
  Pick<StarTrailsProps, "people" | "seed">;

/** People above, the game below: the front page and signing in. */
export function SkyOverLand({
  people = [],
  seed = "scout",
  ...props
}: SkyOverLandProps) {
  const trails = peopleTrails(people, "side");
  const lines = landLines().map((points) => smoothPath(points, false));
  const horizon = lines[0] ?? "";
  const dial = { ...HUB, r: 30 };
  const marks = Array.from({ length: 24 }, (_, index) => index / 24);
  return (
    <ArtSvg {...props} size="fill">
      <g className="scout-art-hub" data-layout="sky">
        <Scenery inner={42} seed={seed} people={trails} />
        <Trails trails={trails} />
        <Line d={tickPath(dial, 5, marks)} width={1.2} tone={0.5} cap="butt" />
        <StarMark orbit={{ ...HUB, r: 24 }} />
      </g>
      <g className="scout-art-hub" data-layout="land">
        <path className="scout-art-land" d={`${horizon}V4H-560Z`} />
        {lines.map((d, index) => (
          <Line
            key={d}
            d={d}
            width={index === 3 ? 2.6 : index % 4 === 0 ? 1.7 : 1.2}
            tone={0.6 - index * 0.02}
            you={index === 3}
          />
        ))}
      </g>
    </ArtSvg>
  );
}
