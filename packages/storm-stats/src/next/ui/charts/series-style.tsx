/**
 * How series are told apart. The theme has one hue, so a series is a colour
 * (accent or ink) and a texture or dash, never a colour alone.
 */
import type { ReactNode } from "react";

const ACCENT = "var(--storm-accent)";
const INK = "var(--storm-text-color-emphasized)";
const SURFACE = "var(--storm-content-bg)";

const LINE_STYLES = [
  { color: ACCENT, dash: undefined },
  { color: INK, dash: "8 4" },
  { color: ACCENT, dash: "2 4" },
  { color: INK, dash: "10 4 2 4" },
] as const;

const FILL_STYLES = [
  { color: ACCENT, texture: "solid" },
  { color: INK, texture: "solid" },
  { color: ACCENT, texture: "hatch" },
  { color: INK, texture: "hatch" },
  { color: ACCENT, texture: "dots" },
  { color: INK, texture: "dots" },
] as const;

function styleAt<T>(styles: readonly T[], index: number): T {
  const style = styles[index];
  if (style === undefined)
    throw new Error(
      `This chart tells at most ${String(styles.length)} series apart; group the rest as "Other"`,
    );
  return style;
}

export function lineStyle(index: number) {
  return styleAt(LINE_STYLES, index);
}

export function fillPaint(id: string, index: number): string {
  const { color, texture } = styleAt(FILL_STYLES, index);
  return texture === "solid" ? color : `url(#${id}-${String(index)})`;
}

/** The patterns `fillPaint(id, ...)` refers to, inside the SVG that uses it. */
export function FillPatterns({
  id,
  count,
}: {
  readonly id: string;
  readonly count: number;
}): ReactNode {
  return (
    <defs>
      {FILL_STYLES.slice(0, count).map(({ color, texture }, index) =>
        texture === "solid" ? null : (
          <pattern
            key={`${color}-${texture}`}
            id={`${id}-${String(index)}`}
            width="6"
            height="6"
            patternUnits="userSpaceOnUse"
            patternTransform={texture === "hatch" ? "rotate(45)" : undefined}
          >
            <rect width="6" height="6" fill={color} />
            {texture === "hatch" ? (
              <rect width="2.5" height="6" fill={SURFACE} />
            ) : (
              <circle cx="3" cy="3" r="1.7" fill={SURFACE} />
            )}
          </pattern>
        ),
      )}
    </defs>
  );
}
