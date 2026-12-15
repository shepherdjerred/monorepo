import palette from "@shepherdjerred/facet-protocol/presentation/palette.json";

export type PaletteSwatch = {
  readonly name: string;
  readonly label: string;
  readonly hex: string;
};

export const PALETTE_SWATCHES: readonly PaletteSwatch[] = palette.swatches;

const NATIVE_SWATCHES: Readonly<Record<string, string>> = Object.fromEntries(
  PALETTE_SWATCHES.map((swatch) => [swatch.name, swatch.hex]),
);

const NAMED_COLORS: Readonly<Record<string, string>> = {
  black: "#000000",
  silver: "#c0c0c0",
  gray: "#808080",
  white: "#ffffff",
  maroon: "#800000",
  red: "#ff0000",
  purple: "#800080",
  fuchsia: "#ff00ff",
  green: "#008000",
  lime: "#00ff00",
  olive: "#808000",
  yellow: "#ffff00",
  navy: "#000080",
  blue: "#0000ff",
  teal: "#008080",
  aqua: "#00ffff",
};

export function swatchColor(raw: string): string | undefined {
  const value = raw.trim().toLowerCase();
  const swatch = NATIVE_SWATCHES[value];
  if (swatch !== undefined) return swatch;
  return /^#[0-9a-f]{3,8}$/.test(value) ? value : NAMED_COLORS[value];
}
