const NATIVE_SWATCHES: Record<string, string> = {
  charcoal: "#808085",
  berry_red: "#b8245e",
  red: "#db4036",
  orange: "#f28526",
  yellow: "#ebba14",
  green: "#29a654",
  teal: "#149ea3",
  blue: "#2973e0",
  grape: "#874dd9",
  magenta: "#e05299",
  salmon: "#f5827a",
  grey: "#9499a1",
};

const NAMED_COLORS: Record<string, string> = {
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
