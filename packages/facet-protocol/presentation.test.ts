import path from "node:path";
import { describe, expect, test } from "vitest";
import audioPalette from "./presentation/audio/palette.json" with { type: "json" };
import colorPolicy from "./presentation/color-policy.json" with { type: "json" };
import feedbackPolicy from "./presentation/feedback.json" with { type: "json" };
import feedbackSchema from "./presentation/feedback.schema.json" with { type: "json" };
import palette from "./presentation/palette.json" with { type: "json" };
import presentationSchema from "./presentation/presentation.schema.json" with { type: "json" };
import referenceMatrix from "./presentation/reference-matrix.json" with { type: "json" };
import tokens from "./presentation/tokens.json" with { type: "json" };
import {
  findDriftedFiles,
  PROTOCOL_PATHS,
  renderGeneratedFiles,
} from "./render-outputs.ts";
import { type JsonSchema, validateAgainstSchema } from "./schema-validator.ts";
import { layoutSwift } from "./swift-layout.ts";
import { verifyGeneratedParity } from "./verify-parity.ts";

function relativeLuminance(hex: string): number {
  const clean = hex.replace("#", "");
  const [r, g, b] = [0, 2, 4].map((offset) => {
    const channel = Number.parseInt(clean.slice(offset, offset + 2), 16) / 255;
    return channel <= 0.04045
      ? channel / 12.92
      : ((channel + 0.055) / 1.055) ** 2.4;
  });
  return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
}

function contrastRatio(foregroundHex: string, backgroundHex: string): number {
  const l1 = relativeLuminance(foregroundHex);
  const l2 = relativeLuminance(backgroundHex);
  const lighter = Math.max(l1, l2);
  const darker = Math.min(l1, l2);
  return (lighter + 0.05) / (darker + 0.05);
}

describe("presentation contract schema validation", () => {
  const pSchema: JsonSchema = presentationSchema;
  const fSchema: JsonSchema = feedbackSchema;

  test("tokens.json conforms to presentation.schema.json root and $defs.tokens", () => {
    expect(validateAgainstSchema(tokens, pSchema, pSchema)).toEqual([]);
    expect(
      validateAgainstSchema(tokens, { $ref: "#/$defs/tokens" }, pSchema),
    ).toEqual([]);
  });

  test("color-policy.json conforms to presentation.schema.json $defs.colorPolicy", () => {
    expect(
      validateAgainstSchema(
        colorPolicy,
        { $ref: "#/$defs/colorPolicy" },
        pSchema,
      ),
    ).toEqual([]);
  });

  test("palette.json conforms to presentation.schema.json $defs.palette", () => {
    expect(
      validateAgainstSchema(palette, { $ref: "#/$defs/palette" }, pSchema),
    ).toEqual([]);
  });

  test("palette.json schema rejects invalid hex and unexpected properties", () => {
    const badHex = {
      ...palette,
      gem: { ...palette.gem, main: "not-a-hex" },
    };
    expect(
      validateAgainstSchema(badHex, { $ref: "#/$defs/palette" }, pSchema)
        .length,
    ).toBeGreaterThan(0);

    const extraField = { ...palette, extra: true };
    expect(
      validateAgainstSchema(extraField, { $ref: "#/$defs/palette" }, pSchema)
        .length,
    ).toBeGreaterThan(0);
  });

  test("feedback.json and audio/palette.json conform to feedback.schema.json", () => {
    expect(validateAgainstSchema(feedbackPolicy, fSchema, fSchema)).toEqual([]);
    expect(
      validateAgainstSchema(
        {
          ...feedbackPolicy,
          defaults: { ...feedbackPolicy.defaults, desktopHaptics: false },
        },
        fSchema,
        fSchema,
      ),
    ).toEqual([]);
    expect(
      validateAgainstSchema(audioPalette, { $ref: "#/$defs/palette" }, fSchema),
    ).toEqual([]);
  });

  test("bundled audio WAVs match palette.json SHA-256 digests", async () => {
    const audioDir = path.join(import.meta.dir, "presentation/audio");
    for (const cue of Object.values(audioPalette.cues)) {
      const bytes = new Uint8Array(
        await Bun.file(path.join(audioDir, cue.file)).arrayBuffer(),
      );
      const digest = new Bun.CryptoHasher("sha256").update(bytes).digest("hex");
      expect(digest).toBe(cue.sha256);
    }
  });

  test("reference-matrix reflects circular priority-tinted checkboxes", () => {
    expect(referenceMatrix.families.desktop.priority).toBe(
      "circular-priority-tinted-checkbox",
    );
  });
});

const lightPairs: readonly (readonly [string, string, string])[] = [
  [
    "light text on canvas",
    palette.light.surfaces.text,
    palette.light.surfaces.canvas,
  ],
  [
    "light text on sidebar",
    palette.light.surfaces.text,
    palette.light.surfaces.sidebar,
  ],
  [
    "light textSecondary on canvas",
    palette.light.surfaces.textSecondary,
    palette.light.surfaces.canvas,
  ],
  [
    "light textSecondary on sidebar",
    palette.light.surfaces.textSecondary,
    palette.light.surfaces.sidebar,
  ],
  [
    "light textTertiary on canvas",
    palette.light.surfaces.textTertiary,
    palette.light.surfaces.canvas,
  ],
  [
    "light textTertiary on sidebar",
    palette.light.surfaces.textTertiary,
    palette.light.surfaces.sidebar,
  ],
  ["light brand on canvas", palette.light.brand, palette.light.surfaces.canvas],
  [
    "light brand on sidebar",
    palette.light.brand,
    palette.light.surfaces.sidebar,
  ],
  ["light brand on brandPill", palette.light.brand, palette.light.brandPill],
  ["light white on brandAction", "#FFFFFF", palette.light.brandAction],
  [
    "light white on brandActionHover",
    "#FFFFFF",
    palette.light.brandActionHover,
  ],
  [
    "light success on canvas",
    palette.light.semantic.success,
    palette.light.surfaces.canvas,
  ],
  [
    "light warning on canvas",
    palette.light.semantic.warning,
    palette.light.surfaces.canvas,
  ],
  [
    "light error on canvas",
    palette.light.semantic.error,
    palette.light.surfaces.canvas,
  ],
  [
    "light p1 on canvas",
    palette.light.priority.p1,
    palette.light.surfaces.canvas,
  ],
  [
    "light p2 on canvas",
    palette.light.priority.p2,
    palette.light.surfaces.canvas,
  ],
  [
    "light p3 on canvas",
    palette.light.priority.p3,
    palette.light.surfaces.canvas,
  ],
  [
    "light p4 on canvas",
    palette.light.priority.p4,
    palette.light.surfaces.canvas,
  ],
  [
    "light overdue on canvas",
    palette.light.dueDate.overdue,
    palette.light.surfaces.canvas,
  ],
  [
    "light today on canvas",
    palette.light.dueDate.today,
    palette.light.surfaces.canvas,
  ],
  [
    "light tomorrow on canvas",
    palette.light.dueDate.tomorrow,
    palette.light.surfaces.canvas,
  ],
  [
    "light thisWeek on canvas",
    palette.light.dueDate.thisWeek,
    palette.light.surfaces.canvas,
  ],
  [
    "light later on canvas",
    palette.light.dueDate.later,
    palette.light.surfaces.canvas,
  ],
];

const darkPairs: readonly (readonly [string, string, string])[] = [
  [
    "dark text on canvas",
    palette.dark.surfaces.text,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark text on sidebar",
    palette.dark.surfaces.text,
    palette.dark.surfaces.sidebar,
  ],
  [
    "dark text on elevated",
    palette.dark.surfaces.text,
    palette.dark.surfaces.elevated,
  ],
  [
    "dark textSecondary on canvas",
    palette.dark.surfaces.textSecondary,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark textSecondary on sidebar",
    palette.dark.surfaces.textSecondary,
    palette.dark.surfaces.sidebar,
  ],
  [
    "dark textSecondary on elevated",
    palette.dark.surfaces.textSecondary,
    palette.dark.surfaces.elevated,
  ],
  [
    "dark textTertiary on canvas",
    palette.dark.surfaces.textTertiary,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark textTertiary on sidebar",
    palette.dark.surfaces.textTertiary,
    palette.dark.surfaces.sidebar,
  ],
  [
    "dark textTertiary on elevated",
    palette.dark.surfaces.textTertiary,
    palette.dark.surfaces.elevated,
  ],
  ["dark brand on canvas", palette.dark.brand, palette.dark.surfaces.canvas],
  ["dark brand on sidebar", palette.dark.brand, palette.dark.surfaces.sidebar],
  ["dark brand on brandPill", palette.dark.brand, palette.dark.brandPill],
  ["dark white on brandAction", "#FFFFFF", palette.dark.brandAction],
  ["dark white on brandActionHover", "#FFFFFF", palette.dark.brandActionHover],
  [
    "dark success on canvas",
    palette.dark.semantic.success,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark warning on canvas",
    palette.dark.semantic.warning,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark error on canvas",
    palette.dark.semantic.error,
    palette.dark.surfaces.canvas,
  ],
  ["dark p1 on canvas", palette.dark.priority.p1, palette.dark.surfaces.canvas],
  ["dark p2 on canvas", palette.dark.priority.p2, palette.dark.surfaces.canvas],
  ["dark p3 on canvas", palette.dark.priority.p3, palette.dark.surfaces.canvas],
  ["dark p4 on canvas", palette.dark.priority.p4, palette.dark.surfaces.canvas],
  [
    "dark overdue on canvas",
    palette.dark.dueDate.overdue,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark today on canvas",
    palette.dark.dueDate.today,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark tomorrow on canvas",
    palette.dark.dueDate.tomorrow,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark thisWeek on canvas",
    palette.dark.dueDate.thisWeek,
    palette.dark.surfaces.canvas,
  ],
  [
    "dark later on canvas",
    palette.dark.dueDate.later,
    palette.dark.surfaces.canvas,
  ],
];

describe("Studio Moss WCAG AA contrast (>= 4.5:1)", () => {
  test.each([...lightPairs, ...darkPairs])(
    "%s meets WCAG AA (>= 4.5:1)",
    (_label, fg, bg) => {
      expect(contrastRatio(fg, bg)).toBeGreaterThanOrEqual(4.5);
    },
  );
});

describe("generated design token outputs", () => {
  const repoRoot = path.resolve(import.meta.dir, "../..");

  test("generated Web CSS, Swift, and C# files exist and keep portable boundaries", async () => {
    const [webCss, swiftTokens, csharpTokens] = await Promise.all([
      Bun.file(
        path.join(
          repoRoot,
          "packages/tasknotes-web/src/ui/generated-tokens.css",
        ),
      ).text(),
      Bun.file(
        path.join(
          repoRoot,
          "packages/tasknotes-macos/Sources/TaskNotesKit/Generated/FacetDesignTokens.swift",
        ),
      ).text(),
      Bun.file(
        path.join(
          repoRoot,
          "packages/tasknotes-windows/src/TaskNotes.Windows.Host/Generated/FacetDesignTokens.cs",
        ),
      ).text(),
    ]);

    expect(webCss).toContain(
      `--facet-brand-light: ${palette.light.brand.toLowerCase()}`,
    );
    expect(webCss).toContain(
      `--facet-brand-dark: ${palette.dark.brand.toLowerCase()}`,
    );
    expect(webCss).toContain("--facet-swatch-charcoal: #808085");
    expect(webCss).toContain("--facet-swatch-moss: #4a6b2a");

    expect(swiftTokens).toContain("import Foundation");
    expect(swiftTokens).toContain("public enum FacetDesignTokens: Sendable");
    expect(swiftTokens).not.toMatch(/\bimport\s+(SwiftUI|AppKit|UIKit)\b/u);
    expect(swiftTokens).toContain(`hex: "${palette.light.brand}"`);
    expect(swiftTokens).toContain(`hex: "${palette.dark.brand}"`);

    expect(csharpTokens).toContain("namespace TaskNotes.Windows.Host;");
    expect(csharpTokens).toContain("public static class FacetDesignTokens");
    expect(csharpTokens).not.toMatch(/Microsoft\.UI|Windows\.UI/u);
    expect(csharpTokens).toContain(`"${palette.light.brand}"`);
    expect(csharpTokens).toContain(`"${palette.dark.brand}"`);
  });
});

describe("committed generator output", () => {
  // The protocol TypeScript and Swift need `typeshare`, which the CI image
  // does not ship; there they are held to parity and Swift layout instead.
  test("is byte-for-byte what the generator renders", async () => {
    const { files, spec } = await renderGeneratedFiles(Bun.which("typeshare"));

    expect(await findDriftedFiles(files)).toEqual([]);
    await verifyGeneratedParity(spec, PROTOCOL_PATHS);
    const protocolSwift = await Bun.file(PROTOCOL_PATHS.swiftPath).text();
    expect(layoutSwift(protocolSwift)).toBe(protocolSwift);
  });

  test("reports a committed file that differs from the render", async () => {
    const { files } = await renderGeneratedFiles(null);

    const stale = files.map((file) => ({
      ...file,
      content: `${file.content}\n`,
    }));

    expect(await findDriftedFiles(stale)).toHaveLength(files.length);
  });

  test("Swift layout refuses an over-long line it cannot wrap", () => {
    expect(() => layoutSwift(`let value = "${"a".repeat(100)}"`)).toThrow(
      "Cannot lay out Swift line",
    );
  });
});
