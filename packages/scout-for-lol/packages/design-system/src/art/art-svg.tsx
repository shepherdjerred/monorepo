import type { ReactNode } from "react";
import { cn } from "#src/lib/cn.ts";

/**
 * How big a piece is on the page.
 *
 * - `avatar`: 40px, beside a chat reply.
 * - `row`: 46px, beside a row. Drawn with fewer, heavier marks.
 * - `card`: 132px, beside a card's headline. 104px in a narrow window.
 * - `feature`: 190px, beside an answer.
 * - `hero`: 260px, a figure in a page's lead panel.
 * - `fill`: as big as whatever holds it.
 */
export type ArtSize = "avatar" | "row" | "card" | "feature" | "hero" | "fill";

/**
 * Where a scene leaves room for words: `side` keeps its subject to the far
 * side, `centre` keeps it around the edge.
 */
export type SceneLayout = "side" | "centre";

export type ArtProps = {
  /**
   * What the piece says, for someone who can't see it. Leave it out when the
   * words beside the piece already say it; the piece is then hidden from
   * assistive technology.
   */
  label?: string;
  className?: string | undefined;
};

/** Whether a piece is too small for a star and fine lines. */
export function isSmall(size: ArtSize): boolean {
  return size === "avatar" || size === "row";
}

/**
 * How strongly each kind of mark is drawn, as an opacity over the text colour.
 * Marks a reader needs keep 3:1 against the panel and the page in every theme
 * (see art.test.tsx); the rest is scenery.
 */
export const artTone = {
  /** Another person's ring, a day still to come. */
  other: 0.72,
  /** The faintest a reader's mark may get: a loss, the last ring of many. */
  least: 0.62,
  /** Scenery: sky, land and guide rings. */
  sceneryMost: 0.5,
  sceneryLeast: 0.2,
  /** The groove a ring runs in. */
  track: 0.14,
} as const;

/** The one `<svg>` every piece is drawn in. */
export function ArtSvg({
  box,
  size,
  fit = "xMidYMid meet",
  label,
  className,
  children,
}: ArtProps & {
  /** Width and height of the drawing. Without it, one unit is one pixel. */
  box?: readonly [number, number];
  size: ArtSize;
  fit?: string;
  children: ReactNode;
}) {
  if (label?.trim() === "") {
    throw new Error(
      "Scout art was given an empty label. Leave it out instead.",
    );
  }
  return (
    <svg
      {...(label === undefined
        ? { "aria-hidden": true }
        : { role: "img", "aria-label": label })}
      className={cn("scout-art", className)}
      data-size={size}
      width="100%"
      height="100%"
      {...(box === undefined
        ? {}
        : {
            viewBox: `0 0 ${String(box[0])} ${String(box[1])}`,
            preserveAspectRatio: fit,
          })}
      focusable="false"
    >
      {children}
    </svg>
  );
}

/** A stroke. `you` gives it the highlight colour, and full strength. */
export function Line({
  d,
  width,
  tone = 1,
  you = false,
  cap = "round",
}: {
  d: string;
  width: number;
  tone?: number;
  you?: boolean;
  cap?: "round" | "butt";
}) {
  if (d === "") return null;
  return (
    <path
      className={you ? "scout-art-line scout-art-line--you" : "scout-art-line"}
      d={d}
      strokeWidth={width}
      strokeLinecap={cap}
      opacity={you ? undefined : Number(tone.toFixed(2))}
    />
  );
}
