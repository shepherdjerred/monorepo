import {
  ArtSvg,
  Line,
  artTone,
  isSmall,
  type ArtProps,
  type ArtSize,
} from "./art-svg.tsx";
import { StarMark } from "./compass-star.tsx";
import { arcPath, pointAt, share, tickPath, type Orbit } from "./geometry.ts";
import { keepWithYou } from "./people.ts";

/** The most parts a person can count at a glance. Above it a ring is smooth. */
export const MOST_COUNTABLE = 12;

/** The most day marks around a ring. Longer spans share marks between days. */
const MOST_TICKS = 62;

/** The most rings that stay apart in one figure. */
export const MOST_RINGS = 14;

const CENTRE = { x: 66, y: 66 };

function ringAt(size: ArtSize, large: number): { orbit: Orbit; width: number } {
  return isSmall(size)
    ? { orbit: { ...CENTRE, r: 54 }, width: 15 }
    : { orbit: { ...CENTRE, r: large }, width: large * 0.145 };
}

/**
 * How far round to draw a ring. Round ends reach past the arc, so a ring that
 * is nearly done is drawn a little short, or 172 of 173 would look finished.
 */
export function drawnPart(part: number, orbit: Orbit, width: number): number {
  if (part >= 1) return 1;
  return Math.min(part, 1 - (1.7 * width) / (2 * Math.PI * orbit.r));
}

function SmoothRing({
  orbit,
  width,
  part,
  you,
}: {
  orbit: Orbit;
  width: number;
  part: number;
  you: boolean;
}) {
  return (
    <>
      <Line d={arcPath(orbit, 0, 1)} width={width} tone={artTone.track} />
      <Line
        d={arcPath(orbit, 0, drawnPart(part, orbit, width))}
        width={width}
        tone={artTone.other}
        you={you}
      />
    </>
  );
}

export type ProgressRingProps = ArtProps & {
  value: number;
  total: number;
  /** This is the reader's own progress. */
  you?: boolean;
  size?: ArtSize;
};

/** How far along something is: a challenge, a dare, a share of games won. */
export function ProgressRing({
  value,
  total,
  you = false,
  size = "card",
  ...props
}: ProgressRingProps) {
  const { orbit, width } = ringAt(size, 55);
  return (
    <ArtSvg {...props} box={[132, 132]} size={size}>
      <SmoothRing
        orbit={orbit}
        width={width}
        part={share(value, total)}
        you={you}
      />
      {isSmall(size) ? null : <StarMark orbit={{ ...CENTRE, r: 22 }} />}
    </ArtSvg>
  );
}

export type TimeRingProps = ArtProps & {
  /** Days, or any other unit, gone by. */
  elapsed: number;
  /** Days from start to end. */
  total: number;
  /** The reader is part of this. */
  you?: boolean;
  size?: ArtSize;
};

/**
 * Time in a competition or a dare. The ring fills as time passes, and the marks
 * around it are the time: one a day, strong for each day still left.
 */
export function TimeRing({
  elapsed,
  total,
  you = false,
  size = "card",
  ...props
}: TimeRingProps) {
  const part = share(elapsed, total);
  const small = isSmall(size);
  const { orbit, width } = ringAt(size, 46);
  const count = small ? 0 : Math.min(MOST_TICKS, Math.max(0, Math.ceil(total)));
  const gone = Math.round(part * count);
  // Each mark sits in the middle of its day, so the ring's end falls between.
  const turns = Array.from({ length: count }, (_, day) => (day + 0.5) / count);
  const edge = { ...CENTRE, r: 65 };
  return (
    <ArtSvg {...props} box={[132, 132]} size={size}>
      <Line
        d={tickPath({ ...edge, r: 63.5 }, 4, turns.slice(0, gone))}
        width={1.2}
        tone={0.36}
        cap="butt"
      />
      <Line
        d={tickPath(edge, 7, turns.slice(gone))}
        width={2}
        tone={artTone.other}
        cap="butt"
      />
      <SmoothRing orbit={orbit} width={width} part={part} you={you} />
      {small ? null : <StarMark orbit={{ ...CENTRE, r: 17 }} />}
    </ArtSvg>
  );
}

/** `open` is a game in a series that has not been played. */
export type GameResult = "win" | "loss" | "open";

export type GamesRingProps = ArtProps & {
  /** Oldest first. */
  results: readonly GameResult[];
  /** These are the reader's own games. */
  you?: boolean;
  size?: ArtSize;
};

/**
 * Recent games, or the games of a series, one part each from twelve o'clock. A
 * win is thick and a loss is thin. With too many games to count it becomes a
 * smooth ring of the share won.
 */
export function GamesRing({
  results,
  you = false,
  size = "card",
  ...props
}: GamesRingProps) {
  const small = isSmall(size);
  const { orbit, width } = ringAt(size, 54);
  const star = small ? null : <StarMark orbit={{ ...CENTRE, r: 23 }} />;
  if (results.length > MOST_COUNTABLE) {
    const played = results.filter((result) => result !== "open").length;
    const won = results.filter((result) => result === "win").length;
    return (
      <ArtSvg {...props} box={[132, 132]} size={size}>
        <SmoothRing
          orbit={orbit}
          width={width}
          part={share(won, played)}
          you={you}
        />
        {star}
      </ArtSvg>
    );
  }
  const part = 1 / Math.max(1, results.length);
  const gap = results.length < 2 ? 0 : small ? 0.014 : 0.0155;
  const arcs = results.map((result, index) => ({
    result,
    d: arcPath(orbit, index * part + gap, (index + 1) * part - gap),
  }));
  const widths = { win: small ? 15 : 7, loss: small ? 6 : 3.4, open: 1.5 };
  return (
    <ArtSvg {...props} box={[132, 132]} size={size}>
      {small ? null : <Line d={arcPath(orbit, 0, 1)} width={13} tone={0.08} />}
      {results.length === 0 ? (
        <Line d={arcPath(orbit, 0, 1)} width={1.5} tone={artTone.least} />
      ) : null}
      {arcs.map(({ d, result }) => (
        <Line
          key={d}
          d={d}
          width={widths[result]}
          tone={result === "win" ? 0.85 : artTone.least}
          you={you && result === "win"}
          cap={small ? "butt" : "round"}
        />
      ))}
      {star}
    </ArtSvg>
  );
}

export type ArtPerson = {
  id: string;
  /** Games played, LP gained: whatever is being compared. */
  value: number;
  you?: boolean;
};

export type PeopleRingsProps = ArtProps & {
  people: readonly ArtPerson[];
  /** What a whole turn is worth. The biggest value reaches 7/8 without it. */
  outOf?: number;
  /** The fewest rings to lay out. Places nobody holds are drawn faint. */
  places?: number;
  size?: ArtSize;
};

/**
 * A group, one ring each, the most in the middle. Past 14 people it keeps the
 * top of the list, and always you.
 */
export function PeopleRings({
  people,
  outOf,
  places = 0,
  size = "hero",
  ...props
}: PeopleRingsProps) {
  const shown = keepWithYou(people, MOST_RINGS);
  const most = Math.max(0, ...shown.map((person) => person.value));
  const whole = outOf ?? most / 0.875;
  const rings = Math.max(shown.length, places);
  const step = Math.min(20, 80 / Math.max(1, rings - 1));
  // A few people sit further out, so the figure still fills its space.
  const outer = Math.min(116, 60 + rings * 14);
  const first = outer - Math.max(0, rings - 1) * step;
  const width = Math.min(6, step * 0.52);
  const centre = { x: 130, y: 130 };
  const orbits = shown.map((_, index) => ({
    ...centre,
    r: first + index * step,
  }));
  // Nobody at all still shows a figure waiting to be filled.
  const guides =
    rings === 0
      ? [36, 56, 76, 96, 116]
      : Array.from(
          { length: rings - shown.length },
          (_, index) => first + (shown.length + index) * step,
        );
  return (
    <ArtSvg {...props} box={[260, 260]} size={size}>
      {guides.map((r) => (
        <Line
          key={r}
          d={arcPath({ ...centre, r }, 0, 1)}
          width={1.5}
          tone={artTone.sceneryLeast}
        />
      ))}
      {shown.map((person, index) => {
        const orbit = orbits[index] ?? { ...centre, r: first };
        const part = share(person.value, whole);
        const you = person.you === true;
        const fade = index / Math.max(1, shown.length - 1);
        const end = pointAt(orbit, part);
        return (
          <g key={person.id}>
            <Line d={arcPath(orbit, 0, 1)} width={1.3} tone={artTone.track} />
            <Line
              d={arcPath(orbit, 0, part)}
              width={you ? width * 1.15 : width}
              tone={0.8 - (0.8 - artTone.least) * fade}
              you={you}
            />
            <circle
              className={
                you ? "scout-art-dot scout-art-dot--you" : "scout-art-dot"
              }
              cx={end.x.toFixed(1)}
              cy={end.y.toFixed(1)}
              r={(width * 1.08).toFixed(1)}
            />
          </g>
        );
      })}
      <StarMark orbit={{ ...centre, r: 20 }} />
    </ArtSvg>
  );
}
