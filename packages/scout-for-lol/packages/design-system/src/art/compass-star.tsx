import {
  ArtSvg,
  Line,
  artTone,
  type ArtProps,
  type ArtSize,
} from "./art-svg.tsx";
import { cn } from "#src/lib/cn.ts";
import { arcPath, starPoints, type Orbit } from "./geometry.ts";

/** The star itself, for use inside another piece. */
export function StarMark({
  orbit,
  quiet = false,
}: {
  orbit: Orbit;
  quiet?: boolean;
}) {
  const waist = orbit.r * 0.22;
  const short = starPoints({ ...orbit, r: orbit.r / 2 }, waist, 0.125);
  const long = starPoints(orbit, waist, 0);
  return (
    <g
      className={
        quiet ? "scout-art-star scout-art-star--quiet" : "scout-art-star"
      }
    >
      <path className="scout-art-star__shade" d={short.shade} />
      <path className="scout-art-star__lit" d={short.lit} />
      <path className="scout-art-star__shade" d={long.shade} />
      <path className="scout-art-star__lit" d={long.lit} />
    </g>
  );
}

export type CompassStarProps = ArtProps & {
  size?: ArtSize;
  /** Scout is busy: the ring opens and the star turns slowly. */
  working?: boolean;
  /** For nothing new: the star in the text colour. */
  quiet?: boolean;
};

const CENTRE = { x: 66, y: 66 };

/**
 * Scout itself: its voice in a chat, a record, a win. While `working` it turns
 * slowly, and stays still for people who ask for less motion, so put the words
 * for what is happening beside it.
 */
export function CompassStar({
  size = "card",
  working = false,
  quiet = false,
  ...props
}: CompassStarProps) {
  const avatar = size === "avatar";
  const ring = { ...CENTRE, r: avatar ? 56 : 60 };
  const line = avatar ? 5 : 1.5;
  return (
    <ArtSvg
      {...props}
      box={[132, 132]}
      size={size}
      className={cn(working && "scout-art--working", props.className)}
    >
      {working ? (
        <>
          <Line d={arcPath(ring, 0.06, 0.5)} width={avatar ? 8 : 5} you />
          <Line
            d={arcPath(ring, 0.63, 0.89)}
            width={avatar ? 5 : 3}
            tone={artTone.least}
          />
        </>
      ) : (
        <Line d={arcPath(ring, 0, 1)} width={line} tone={artTone.sceneryMost} />
      )}
      <StarMark orbit={{ ...CENTRE, r: avatar ? 38 : 54 }} quiet={quiet} />
    </ArtSvg>
  );
}
