import type { themeCatalog } from "./catalog.ts";

export type EffectKind = NonNullable<
  (typeof themeCatalog.themes)[number]["effect"]
>;
export type AppearanceMode = "light" | "dark";
export type LedgeStyle = "snow" | "leaves" | "petals" | "none";

export type EffectSpec = {
  readonly desktopCount: number;
  readonly mobileCount: number;
  readonly direction: "down" | "up";
  readonly windBase: number;
  readonly windGust: number;
  readonly windFreqA: number;
  readonly windFreqB: number;
  readonly speedRange: readonly [number, number];
  readonly sizeRange: readonly [number, number];
  readonly alphaRange: readonly [number, number];
  readonly swayAmpRange: readonly [number, number];
  readonly swayFreqRange: readonly [number, number];
  readonly spinRange: readonly [number, number];
  readonly flutterSpeedRange: readonly [number, number];
  readonly edgeFadePx: number;
  readonly variantCount: number;
  readonly ledgeStyle: LedgeStyle;
  readonly mistColors: readonly [string, string];
  readonly palettes: Readonly<Record<AppearanceMode, readonly string[]>>;
};

export const EFFECT_KINDS: readonly EffectKind[] = [
  "snow",
  "leaves",
  "petals",
  "sparks",
  "hearts",
  "confetti",
  "ghosts",
];

export const EFFECT_SPECS: Readonly<Record<EffectKind, EffectSpec>> = {
  snow: {
    desktopCount: 220,
    mobileCount: 80,
    direction: "down",
    windBase: 10,
    windGust: 24,
    windFreqA: 0.21,
    windFreqB: 0.08,
    speedRange: [24, 96],
    sizeRange: [4, 19],
    alphaRange: [0.46, 0.96],
    swayAmpRange: [10, 32],
    swayFreqRange: [0.45, 1.4],
    spinRange: [-0.6, 0.6],
    flutterSpeedRange: [0.8, 1.9],
    edgeFadePx: 50,
    variantCount: 6,
    ledgeStyle: "snow",
    mistColors: ["212,236,255", "182,220,252"],
    palettes: {
      light: ["#ffffff", "#edf6ff", "#dff0ff"],
      dark: ["#ffffff", "#edf6ff", "#d4ecff"],
    },
  },
  leaves: {
    desktopCount: 86,
    mobileCount: 36,
    direction: "down",
    windBase: 15,
    windGust: 32,
    windFreqA: 0.25,
    windFreqB: 0.1,
    speedRange: [28, 74],
    sizeRange: [14, 26],
    alphaRange: [0.64, 0.96],
    swayAmpRange: [22, 54],
    swayFreqRange: [0.7, 1.55],
    spinRange: [-0.85, 0.85],
    flutterSpeedRange: [1.3, 2.9],
    edgeFadePx: 52,
    variantCount: 10,
    ledgeStyle: "leaves",
    mistColors: ["232,148,54", "196,94,32"],
    palettes: {
      light: ["#c9442a", "#e06d22", "#e8a52c", "#ad3e22", "#d18426"],
      dark: ["#f06548", "#ff913f", "#ffc754", "#de643c", "#f2aa42"],
    },
  },
  petals: {
    desktopCount: 112,
    mobileCount: 48,
    direction: "down",
    windBase: 12,
    windGust: 26,
    windFreqA: 0.23,
    windFreqB: 0.09,
    speedRange: [22, 62],
    sizeRange: [10, 20],
    alphaRange: [0.58, 0.94],
    swayAmpRange: [18, 44],
    swayFreqRange: [0.65, 1.45],
    spinRange: [-0.95, 0.95],
    flutterSpeedRange: [1.2, 2.6],
    edgeFadePx: 50,
    variantCount: 4,
    ledgeStyle: "petals",
    mistColors: ["255,202,222", "226,184,242"],
    palettes: {
      light: ["#f5a6be", "#ed7fa3", "#fff0f5", "#cdb4f0"],
      dark: ["#ffd4e1", "#fa9ebd", "#fff6f9", "#e5d7fa"],
    },
  },
  sparks: {
    desktopCount: 112,
    mobileCount: 48,
    direction: "up",
    windBase: 3,
    windGust: 14,
    windFreqA: 0.18,
    windFreqB: 0.07,
    speedRange: [15, 42],
    sizeRange: [10, 22],
    alphaRange: [0.54, 0.96],
    swayAmpRange: [12, 32],
    swayFreqRange: [0.5, 1.25],
    spinRange: [0, 0],
    // Slow breathing cadence (< 0.55 Hz) to remain calm and WCAG 2.3.1 safe.
    flutterSpeedRange: [1.2, 2.6],
    edgeFadePx: 58,
    variantCount: 4,
    ledgeStyle: "none",
    mistColors: ["255,214,110", "110,236,220"],
    palettes: {
      light: ["#ffd24d", "#ff9f2e", "#fff4b8", "#48d9c8"],
      dark: ["#ffe985", "#ffbd4a", "#fffce0", "#82faf0"],
    },
  },
  hearts: {
    desktopCount: 74,
    mobileCount: 32,
    direction: "up",
    windBase: 4,
    windGust: 12,
    windFreqA: 0.19,
    windFreqB: 0.08,
    speedRange: [20, 50],
    sizeRange: [12, 22],
    alphaRange: [0.5, 0.88],
    swayAmpRange: [12, 28],
    swayFreqRange: [0.55, 1.25],
    spinRange: [0, 0],
    flutterSpeedRange: [0.8, 1.5],
    edgeFadePx: 56,
    variantCount: 4,
    ledgeStyle: "none",
    mistColors: ["242,144,174", "214,96,132"],
    palettes: {
      light: ["#e05275", "#f28ea8", "#c4345a", "#f9bdd0"],
      dark: ["#f77c9b", "#fcb4c8", "#e8547a", "#ffe0e9"],
    },
  },
  confetti: {
    desktopCount: 112,
    mobileCount: 48,
    direction: "down",
    windBase: 7,
    windGust: 22,
    windFreqA: 0.26,
    windFreqB: 0.11,
    speedRange: [34, 82],
    sizeRange: [9, 17],
    alphaRange: [0.64, 0.96],
    swayAmpRange: [16, 38],
    swayFreqRange: [0.8, 1.75],
    spinRange: [-1.6, 1.6],
    flutterSpeedRange: [2.1, 4.2],
    edgeFadePx: 48,
    variantCount: 10,
    ledgeStyle: "none",
    mistColors: ["248,214,118", "130,180,255"],
    palettes: {
      light: ["#ecc244", "#d9e3f5", "#2fc9aa", "#548ff2", "#eb86a3"],
      dark: ["#ffe07a", "#edf3ff", "#6cf2d6", "#87b8ff", "#ffaec5"],
    },
  },
  ghosts: {
    desktopCount: 24,
    mobileCount: 10,
    direction: "up",
    windBase: 0,
    windGust: 16,
    windFreqA: 0.16,
    windFreqB: 0.06,
    speedRange: [15, 34],
    sizeRange: [28, 46],
    alphaRange: [0.36, 0.66],
    swayAmpRange: [22, 46],
    swayFreqRange: [0.42, 0.9],
    spinRange: [0, 0],
    flutterSpeedRange: [2.1, 3.4],
    edgeFadePx: 84,
    variantCount: 1,
    ledgeStyle: "none",
    mistColors: ["182,134,232", "128,84,186"],
    palettes: {
      light: ["#f4ecff"],
      dark: ["#f4ecff"],
    },
  },
};
