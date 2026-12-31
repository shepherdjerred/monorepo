import type { CSSProperties, ReactNode } from "react";
import { StormLink } from "./link.tsx";
import { TooltipGroup, tooltipMark } from "./tooltip-group.tsx";

/**
 * The area the image shows. Pins and outlines use the same units, so world
 * coordinates work: `{ left: -8000, top: -5200, width: 16000, height: 10400 }`.
 */
export type MapBounds = {
  readonly left?: number;
  readonly top?: number;
  readonly width: number;
  readonly height: number;
};

export type MapPin = {
  readonly id: string;
  readonly x: number;
  readonly y: number;
  readonly label: string;
  /** More text, such as "86 chunks". */
  readonly detail?: string;
  /**
   * `flag` shows its label on the map; `dot` and `badge` show theirs in a
   * tooltip. A badge has short text on it, such as "I4".
   */
  readonly kind?: "flag" | "dot" | "badge";
  readonly badge?: string;
  /** Decorative; flags only. */
  readonly icon?: ReactNode;
  /** Any CSS colour for a dot. Defaults to the theme's accent. */
  readonly color?: string;
  readonly href?: string;
};

export type MapOutline = {
  readonly id: string;
  /** Closed rings of [x, y]. A ring inside another cuts a hole. */
  readonly rings: readonly (readonly (readonly [number, number])[])[];
  /** Any CSS colour. */
  readonly color?: string;
};

export type PinnedMapProps = {
  readonly src: string;
  /** Describes the map; also names the group of pins. */
  readonly alt: string;
  readonly bounds: MapBounds;
  /** Arrow keys visit the pins in this order. */
  readonly pins?: readonly MapPin[];
  /** Decorative: say in `alt` or nearby text what they mean. */
  readonly outlines?: readonly MapOutline[];
};

function ringPath(ring: readonly (readonly [number, number])[]): string {
  return `M${ring.map(([x, y]) => `${String(x)} ${String(y)}`).join("L")}Z`;
}

function percent(value: number): string {
  return `${String(value * 100)}%`;
}

function Pin({
  pin,
  left,
  top,
}: {
  readonly pin: MapPin;
  readonly left: number;
  readonly top: number;
}): ReactNode {
  const { kind = "flag", label, detail, href } = pin;
  const position: CSSProperties & Record<`--${string}`, string | undefined> = {
    "--pin-x": percent(left),
    "--pin-y": percent(top),
    "--pin-color": pin.color,
  };
  const shared = {
    ...tooltipMark(detail === undefined ? label : `${label}, ${detail}`, {
      kind: href === undefined ? "image" : "link",
      silent: kind === "flag",
    }),
    className: "stormPin",
    "data-kind": kind,
    // Labels near the right edge grow towards the middle.
    "data-side": left > 0.7 ? "left" : "right",
    style: position,
  };
  const content =
    kind === "flag" ? (
      <>
        {pin.icon === undefined ? null : (
          <span className="stormIcon" aria-hidden="true">
            {pin.icon}
          </span>
        )}
        <b>{label}</b>
        {detail === undefined ? null : <small> {detail}</small>}
      </>
    ) : (
      pin.badge
    );
  return href === undefined ? (
    <span {...shared}>{content}</span>
  ) : (
    <StormLink {...shared} href={href}>
      {content}
    </StormLink>
  );
}

/** A still picture with pins and outlines. It does not zoom or pan. */
export function PinnedMap({
  src,
  alt,
  bounds,
  pins = [],
  outlines = [],
}: PinnedMapProps): ReactNode {
  const { left = 0, top = 0, width, height } = bounds;
  const picture = (
    <>
      {/* With pins, the group around the picture carries the name. */}
      <img src={src} alt={pins.length === 0 ? alt : ""} loading="lazy" />
      {outlines.length === 0 ? null : (
        <svg
          viewBox={[left, top, width, height].join(" ")}
          preserveAspectRatio="none"
          aria-hidden="true"
        >
          {outlines.map((outline) => (
            <path
              key={outline.id}
              d={outline.rings.map((ring) => ringPath(ring)).join("")}
              fillRule="evenodd"
              style={{ color: outline.color }}
            />
          ))}
        </svg>
      )}
    </>
  );
  const style = { aspectRatio: `${String(width)} / ${String(height)}` };
  if (pins.length === 0)
    return (
      <div className="stormMap" style={style}>
        {picture}
      </div>
    );
  return (
    <TooltipGroup label={alt} className="stormMap" style={style}>
      {picture}
      {pins.map((pin) => (
        <Pin
          key={pin.id}
          pin={pin}
          left={(pin.x - left) / width}
          top={(pin.y - top) / height}
        />
      ))}
    </TooltipGroup>
  );
}
