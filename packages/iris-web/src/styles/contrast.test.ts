import { describe, expect, test } from "vitest";

const TOKENS_CSS = await Bun.file(
  new URL("tokens.css", import.meta.url),
).text();
const HEX_TOKEN_RE = /(--[\w-]+):\s*(#[0-9a-fA-F]{6})\s*;/gu;

const TOKEN_HEX = new Map<string, string>();
for (const match of TOKENS_CSS.matchAll(HEX_TOKEN_RE)) {
  const name = match[1];
  const hex = match[2];
  if (name !== undefined && hex !== undefined) {
    TOKEN_HEX.set(name, hex.toLowerCase());
  }
}

function tokenHex(name: string): string {
  const hex = TOKEN_HEX.get(name);
  if (hex === undefined) {
    throw new Error(`Missing hex token ${name} in tokens.css`);
  }
  return hex;
}

function linearizeChannel(channel: number): number {
  const srgb = channel / 255;
  return srgb <= 0.03928 ? srgb / 12.92 : ((srgb + 0.055) / 1.055) ** 2.4;
}

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const r = Number.parseInt(clean.slice(0, 2), 16);
  const g = Number.parseInt(clean.slice(2, 4), 16);
  const b = Number.parseInt(clean.slice(4, 6), 16);
  return (
    0.2126 * linearizeChannel(r) +
    0.7152 * linearizeChannel(g) +
    0.0722 * linearizeChannel(b)
  );
}

function contrastRatio(hexA: string, hexB: string): number {
  const l1 = relativeLuminance(hexA);
  const l2 = relativeLuminance(hexB);
  const bright = Math.max(l1, l2);
  const dark = Math.min(l1, l2);
  return (bright + 0.05) / (dark + 0.05);
}

type ContrastPair = {
  readonly name: string;
  readonly fgToken: string;
  readonly bgToken: string;
  readonly minRatio: number;
};

const SYNTAX_TOKENS = [
  "comment",
  "kw",
  "fn",
  "str",
  "num",
  "type",
  "prop",
  "punct",
] as const;

const CONTRAST_PAIRS: readonly ContrastPair[] = [
  {
    name: "light primary on canvas",
    fgToken: "--fg-primary-light",
    bgToken: "--bg-canvas-light",
    minRatio: 4.5,
  },
  {
    name: "light secondary on sidebar",
    fgToken: "--fg-secondary-light",
    bgToken: "--bg-sidebar-light",
    minRatio: 4.5,
  },
  {
    name: "light muted on sidebar",
    fgToken: "--fg-muted-light",
    bgToken: "--bg-sidebar-light",
    minRatio: 4.5,
  },
  {
    name: "light accent-fg on accent",
    fgToken: "--accent-fg-light",
    bgToken: "--accent-light",
    minRatio: 4.5,
  },
  {
    name: "light warn-fg on warn",
    fgToken: "--warn-fg-light",
    bgToken: "--warn-light",
    minRatio: 4.5,
  },
  {
    name: "light viz-active-fg on iris-viz-blue",
    fgToken: "--viz-active-fg-light",
    bgToken: "--iris-viz-blue-light",
    minRatio: 4.5,
  },
  {
    name: "light danger on surface",
    fgToken: "--danger-light",
    bgToken: "--bg-surface-light",
    minRatio: 4.5,
  },
  {
    name: "light scrollbar-thumb on scrollbar-track",
    fgToken: "--scrollbar-thumb-light",
    bgToken: "--scrollbar-track-light",
    minRatio: 3,
  },
  {
    name: "light scrollbar-thumb on canvas",
    fgToken: "--scrollbar-thumb-light",
    bgToken: "--bg-canvas-light",
    minRatio: 3,
  },
  {
    name: "dark primary on canvas",
    fgToken: "--fg-primary-dark",
    bgToken: "--bg-canvas-dark",
    minRatio: 4.5,
  },
  {
    name: "dark secondary on surface",
    fgToken: "--fg-secondary-dark",
    bgToken: "--bg-surface-dark",
    minRatio: 4.5,
  },
  {
    name: "dark muted on subtle",
    fgToken: "--fg-muted-dark",
    bgToken: "--bg-subtle-dark",
    minRatio: 4.5,
  },
  {
    name: "dark accent-fg on accent",
    fgToken: "--accent-fg-dark",
    bgToken: "--accent-dark",
    minRatio: 4.5,
  },
  {
    name: "dark warn-fg on warn",
    fgToken: "--warn-fg-dark",
    bgToken: "--warn-dark",
    minRatio: 4.5,
  },
  {
    name: "dark viz-active-fg on iris-viz-blue",
    fgToken: "--viz-active-fg-dark",
    bgToken: "--iris-viz-blue-dark",
    minRatio: 4.5,
  },
  {
    name: "dark danger on surface",
    fgToken: "--danger-dark",
    bgToken: "--bg-surface-dark",
    minRatio: 4.5,
  },
  {
    name: "dark scrollbar-thumb on scrollbar-track",
    fgToken: "--scrollbar-thumb-dark",
    bgToken: "--scrollbar-track-dark",
    minRatio: 3,
  },
  {
    name: "dark scrollbar-thumb on canvas",
    fgToken: "--scrollbar-thumb-dark",
    bgToken: "--bg-canvas-dark",
    minRatio: 3,
  },
  ...SYNTAX_TOKENS.flatMap((tok): readonly ContrastPair[] => [
    {
      name: `light tok-${tok} on bg-code`,
      fgToken: `--tok-${tok}-light`,
      bgToken: "--bg-code-light",
      minRatio: 4.5,
    },
    {
      name: `dark tok-${tok} on bg-code`,
      fgToken: `--tok-${tok}-dark`,
      bgToken: "--bg-code-dark",
      minRatio: 4.5,
    },
  ]),
];

describe("Iris editorial Light/Dark palette WCAG AA contrast", () => {
  for (const pair of CONTRAST_PAIRS) {
    test(`${pair.name} meets ${String(pair.minRatio)}:1`, () => {
      expect(
        contrastRatio(tokenHex(pair.fgToken), tokenHex(pair.bgToken)),
      ).toBeGreaterThanOrEqual(pair.minRatio);
    });
  }
});
