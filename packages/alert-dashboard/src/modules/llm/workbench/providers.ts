/**
 * One fixed colour per provider, from Hub's validated chart palette, so a
 * filter never repaints the providers that remain. The order is the stacking
 * order the palette was checked in.
 */
import type { ThemedColor } from "#client/charts/chart-palette.ts";

const PROVIDER_ORDER: readonly string[] = [
  "openai",
  "anthropic",
  "google",
  "groq",
  "xai",
  "meta",
];

const COLORS: Readonly<Record<string, ThemedColor>> = {
  openai: { light: "#1baf7a", dark: "#199e70" },
  anthropic: { light: "#eda100", dark: "#c98500" },
  google: { light: "#2a78d6", dark: "#3987e5" },
  groq: { light: "#eb6834", dark: "#d95926" },
  xai: { light: "#4a3aa7", dark: "#9085e9" },
  meta: { light: "#e87ba4", dark: "#d55181" },
};
const RETIRED: ThemedColor = { light: "#6b6c65", dark: "#878981" };

export function providerColor(provider: string): ThemedColor {
  return COLORS[provider] ?? RETIRED;
}

export function providerRank(provider: string): number {
  const index = PROVIDER_ORDER.indexOf(provider);
  return index === -1 ? PROVIDER_ORDER.length : index;
}
