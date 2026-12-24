import { z } from "zod";

/** Shapes of `presentation/palette.json` and `presentation/tokens.json`. */

const ThemePaletteSchema = z.object({
  brand: z.string(),
  brandAction: z.string(),
  brandActionHover: z.string(),
  brandPill: z.string(),
  surfaces: z.object({
    canvas: z.string(),
    sidebar: z.string(),
    elevated: z.string(),
    separator: z.string(),
    control: z.string(),
    check: z.string(),
    text: z.string(),
    textSecondary: z.string(),
    textTertiary: z.string(),
  }),
  semantic: z.object({
    success: z.string(),
    warning: z.string(),
    error: z.string(),
  }),
  priority: z.object({
    p1: z.string(),
    p2: z.string(),
    p3: z.string(),
    p4: z.string(),
  }),
  dueDate: z.object({
    overdue: z.string(),
    today: z.string(),
    tomorrow: z.string(),
    thisWeek: z.string(),
    later: z.string(),
  }),
});

export const PaletteSchema = z.object({
  schemaVersion: z.number(),
  brandName: z.string(),
  gem: z.object({
    main: z.string(),
    light: z.string(),
    tileTop: z.string(),
    tileBottom: z.string(),
  }),
  light: ThemePaletteSchema,
  dark: ThemePaletteSchema,
  priorityTintOpacity: z.number(),
  swatches: z.array(
    z.object({ name: z.string(), label: z.string(), hex: z.string() }),
  ),
});

export const TokensSchema = z.object({
  spacing: z.record(z.string(), z.number()),
  radii: z.record(z.string(), z.number()),
  motion: z.object({
    milliseconds: z.record(z.string(), z.number()),
  }),
});

export type ThemePaletteSpec = z.infer<typeof ThemePaletteSchema>;
export type PaletteSpec = z.infer<typeof PaletteSchema>;
export type TokensSpec = z.infer<typeof TokensSchema>;

export function parseHexRgb(hex: string): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
} {
  if (!/^#[0-9a-f]{6}$/iu.test(hex)) {
    throw new Error(`Invalid 6-digit hex color in palette.json: '${hex}'`);
  }
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}
