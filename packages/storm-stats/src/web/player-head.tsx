import type { CSSProperties } from "react";
import "./player-head.css";

const AVATAR_PALETTES: readonly (readonly [string, string, string])[] = [
  ["#0d5c50", "#2dd4bf", "#d9fbee"],
  ["#1d4ed8", "#60a5fa", "#dbeafe"],
  ["#6d28d9", "#a78bfa", "#ede9fe"],
  ["#9a3412", "#fb923c", "#ffedd5"],
  ["#0f766e", "#34d399", "#d1fae5"],
  ["#854d0e", "#facc15", "#fef9c3"],
  ["#9f1239", "#fb7185", "#ffe4e6"],
  ["#1e3a8a", "#38bdf8", "#e0f2fe"],
];

export type AvatarDescriptor = {
  readonly bg: string;
  readonly primary: string;
  readonly highlight: string;
  readonly activePixels: readonly (readonly [number, number])[];
};

function hashSeed(seed: string): number {
  let hash = 2_166_136_261;
  for (const ch of seed) {
    const code = ch.codePointAt(0) ?? 0;
    hash ^= code;
    hash = Math.imul(hash, 16_777_619);
  }
  return hash >>> 0;
}

export function buildAvatarDescriptor(seed: string): AvatarDescriptor {
  const hash = hashSeed(seed.toLowerCase());
  const palette = AVATAR_PALETTES[hash % AVATAR_PALETTES.length] ?? [
    "#0d5c50",
    "#2dd4bf",
    "#d9fbee",
  ];
  const pixels: [number, number][] = [];
  let bitCursor = hash ^ 2_779_096_410;

  for (let y = 1; y < 7; y += 1) {
    for (let x = 1; x < 4; x += 1) {
      const bit = bitCursor & 1;
      bitCursor = (bitCursor >>> 1) | ((bitCursor & 1) << 30);
      const isEyeSlot = y === 3 && x === 2;
      if (bit === 1 && !isEyeSlot) {
        pixels.push([x, y], [7 - x, y]);
      }
    }
  }

  return {
    bg: palette[0],
    primary: palette[1],
    highlight: palette[2],
    activePixels: pixels,
  };
}

type SkinHeadStyle = CSSProperties & { readonly "--skin": string };

/**
 * Same-origin URL of a skin PNG (the CSP only allows `img-src 'self' data:`).
 * The path avoids words like avatar or track that content blockers match.
 */
export function skinHeadUrl(skinHash: string): string {
  // Browsers keep a head for a year, so the number goes up whenever the
  // server changes what it draws.
  return `/api/v1/heads/${skinHash}.png?v=2`;
}

/**
 * A player's head: their real skin when the server knows one (`skinHash`),
 * otherwise the generated avatar for the seed. A null hash means no custom
 * skin is known, which is a normal state, not an error.
 */
export function PlayerAvatar({
  seed,
  skinHash = null,
  large = false,
}: {
  readonly seed: string;
  readonly skinHash?: string | null | undefined;
  readonly large?: boolean;
}) {
  if (skinHash !== null) {
    const style: SkinHeadStyle = {
      "--skin": `url("${skinHeadUrl(skinHash)}")`,
    };
    return (
      <span
        aria-hidden="true"
        data-skin-hash={skinHash}
        className={large ? "mc-head mc-head-lg" : "mc-head"}
        style={style}
      />
    );
  }
  const descriptor = buildAvatarDescriptor(seed);
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 8 8"
      shapeRendering="crispEdges"
      className={large ? "mc-avatar mc-avatar-lg" : "mc-avatar"}
    >
      <rect x="0" y="0" width="8" height="8" fill={descriptor.bg} />
      <rect x="1" y="0" width="6" height="2" fill={descriptor.primary} />
      {descriptor.activePixels.map(([x, y]) => (
        <rect
          key={`${String(x)}-${String(y)}`}
          x={x}
          y={y}
          width="1"
          height="1"
          fill={y <= 2 ? descriptor.highlight : descriptor.primary}
        />
      ))}
      <rect x="2" y="3" width="1" height="1" fill="#ffffff" />
      <rect x="5" y="3" width="1" height="1" fill="#ffffff" />
    </svg>
  );
}
