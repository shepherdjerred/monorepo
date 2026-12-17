import { mkdir, mkdtemp, rm } from "node:fs/promises";
import os from "node:os";
import path from "node:path";

import { writeFileIfChanged } from "./generate-csharp.ts";

const GENERATOR_NAME = "facet-protocol";
const GENERATOR_VERSION = "0.1.0";

export interface ThemePaletteSpec {
  readonly brand: string;
  readonly brandAction: string;
  readonly brandActionHover: string;
  readonly brandPill: string;
  readonly surfaces: {
    readonly canvas: string;
    readonly sidebar: string;
    readonly elevated: string;
    readonly separator: string;
    readonly control: string;
    readonly check: string;
    readonly text: string;
    readonly textSecondary: string;
    readonly textTertiary: string;
  };
  readonly semantic: {
    readonly success: string;
    readonly warning: string;
    readonly error: string;
  };
  readonly priority: {
    readonly p1: string;
    readonly p2: string;
    readonly p3: string;
    readonly p4: string;
  };
  readonly dueDate: {
    readonly overdue: string;
    readonly today: string;
    readonly tomorrow: string;
    readonly thisWeek: string;
    readonly later: string;
  };
}

export interface SwatchSpec {
  readonly name: string;
  readonly label: string;
  readonly hex: string;
}

export interface PaletteSpec {
  readonly schemaVersion: number;
  readonly brandName: string;
  readonly gem: {
    readonly main: string;
    readonly light: string;
    readonly tileTop: string;
    readonly tileBottom: string;
  };
  readonly light: ThemePaletteSpec;
  readonly dark: ThemePaletteSpec;
  readonly priorityTintOpacity: number;
  readonly swatches: readonly SwatchSpec[];
}

interface TokensSpec {
  readonly spacing: Record<string, number>;
  readonly radii: Record<string, number>;
  readonly motion: {
    readonly milliseconds: Record<string, number>;
  };
}

function parseHexRgb(hex: string): {
  readonly r: number;
  readonly g: number;
  readonly b: number;
} {
  if (!/^#[0-9A-Fa-f]{6}$/u.test(hex)) {
    throw new Error(`Invalid 6-digit hex color in palette.json: '${hex}'`);
  }
  return {
    r: Number.parseInt(hex.slice(1, 3), 16),
    g: Number.parseInt(hex.slice(3, 5), 16),
    b: Number.parseInt(hex.slice(5, 7), 16),
  };
}

function camelToKebab(value: string): string {
  return value.replaceAll(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();
}

function renderThemeCssDeclarations(
  theme: ThemePaletteSpec,
  suffix: "light" | "dark",
): string[] {
  return [
    `  --facet-brand-${suffix}: ${theme.brand};`,
    `  --facet-brand-action-${suffix}: ${theme.brandAction};`,
    `  --facet-brand-action-hover-${suffix}: ${theme.brandActionHover};`,
    `  --facet-brand-pill-${suffix}: ${theme.brandPill};`,
    `  --facet-canvas-${suffix}: ${theme.surfaces.canvas};`,
    `  --facet-sidebar-${suffix}: ${theme.surfaces.sidebar};`,
    `  --facet-elevated-${suffix}: ${theme.surfaces.elevated};`,
    `  --facet-separator-${suffix}: ${theme.surfaces.separator};`,
    `  --facet-control-${suffix}: ${theme.surfaces.control};`,
    `  --facet-check-${suffix}: ${theme.surfaces.check};`,
    `  --facet-text-${suffix}: ${theme.surfaces.text};`,
    `  --facet-text-secondary-${suffix}: ${theme.surfaces.textSecondary};`,
    `  --facet-text-tertiary-${suffix}: ${theme.surfaces.textTertiary};`,
    `  --facet-success-${suffix}: ${theme.semantic.success};`,
    `  --facet-warning-${suffix}: ${theme.semantic.warning};`,
    `  --facet-error-${suffix}: ${theme.semantic.error};`,
    `  --facet-priority-p1-${suffix}: ${theme.priority.p1};`,
    `  --facet-priority-p2-${suffix}: ${theme.priority.p2};`,
    `  --facet-priority-p3-${suffix}: ${theme.priority.p3};`,
    `  --facet-priority-p4-${suffix}: ${theme.priority.p4};`,
    `  --facet-due-overdue-${suffix}: ${theme.dueDate.overdue};`,
    `  --facet-due-today-${suffix}: ${theme.dueDate.today};`,
    `  --facet-due-tomorrow-${suffix}: ${theme.dueDate.tomorrow};`,
    `  --facet-due-this-week-${suffix}: ${theme.dueDate.thisWeek};`,
    `  --facet-due-later-${suffix}: ${theme.dueDate.later};`,
  ];
}

function renderActiveCssBindings(
  suffix: "light" | "dark",
  indent = "  ",
): string[] {
  const keys = [
    "brand",
    "brand-action",
    "brand-action-hover",
    "brand-pill",
    "canvas",
    "sidebar",
    "elevated",
    "separator",
    "control",
    "check",
    "text",
    "text-secondary",
    "text-tertiary",
    "success",
    "warning",
    "error",
    "priority-p1",
    "priority-p2",
    "priority-p3",
    "priority-p4",
    "due-overdue",
    "due-today",
    "due-tomorrow",
    "due-this-week",
    "due-later",
  ];
  return keys.map(
    (key) => `${indent}--facet-${key}: var(--facet-${key}-${suffix});`,
  );
}

export function renderWebTokensCss(
  palette: PaletteSpec,
  tokens: TokensSpec,
): string {
  const spacingLines = Object.entries(tokens.spacing).map(
    ([key, px]) =>
      `  --facet-space-${camelToKebab(key)}: ${String(px / 16)}rem;`,
  );
  const radiusLines = Object.entries(tokens.radii).map(([key, px]) => {
    const value = px >= 999 ? "999px" : `${String(px / 16)}rem`;
    return `  --facet-radius-${camelToKebab(key)}: ${value};`;
  });
  const motionLines = Object.entries(tokens.motion.milliseconds).map(
    ([key, ms]) => `  --facet-motion-${camelToKebab(key)}: ${String(ms)}ms;`,
  );
  const swatchLines = palette.swatches.map(
    (swatch) =>
      `  --facet-swatch-${swatch.name.replaceAll("_", "-")}: ${swatch.hex};`,
  );

  return `/* Generated by ${GENERATOR_NAME} from presentation/palette.json and presentation/tokens.json. Do not edit by hand. */

:root {
  --facet-gem-main: ${palette.gem.main};
  --facet-gem-light: ${palette.gem.light};
  --facet-gem-tile-top: ${palette.gem.tileTop};
  --facet-gem-tile-bottom: ${palette.gem.tileBottom};
  --facet-priority-tint-opacity: ${String(palette.priorityTintOpacity)};
${spacingLines.join("\n")}
${radiusLines.join("\n")}
${motionLines.join("\n")}
${renderThemeCssDeclarations(palette.light, "light").join("\n")}
${renderThemeCssDeclarations(palette.dark, "dark").join("\n")}
${renderActiveCssBindings("light").join("\n")}
${swatchLines.join("\n")}
}

:root[data-theme="dark"] {
${renderActiveCssBindings("dark").join("\n")}
}

@media (prefers-color-scheme: dark) {
  :root:not([data-theme="light"]) {
${renderActiveCssBindings("dark", "    ").join("\n")}
  }
}
`;
}

function swiftRgbLiteral(hex: string): string {
  const { r, g, b } = parseHexRgb(hex);
  return `RGBColor(hex: "${hex}", red: ${String(r)} / 255.0, green: ${String(g)} / 255.0, blue: ${String(b)} / 255.0)`;
}

function renderSwiftTheme(theme: ThemePaletteSpec): string {
  return `ThemePalette(
        brand: ${swiftRgbLiteral(theme.brand)},
        brandAction: ${swiftRgbLiteral(theme.brandAction)},
        brandActionHover: ${swiftRgbLiteral(theme.brandActionHover)},
        brandPill: ${swiftRgbLiteral(theme.brandPill)},
        surfaces: SurfacePalette(
            canvas: ${swiftRgbLiteral(theme.surfaces.canvas)},
            sidebar: ${swiftRgbLiteral(theme.surfaces.sidebar)},
            elevated: ${swiftRgbLiteral(theme.surfaces.elevated)},
            separator: ${swiftRgbLiteral(theme.surfaces.separator)},
            control: ${swiftRgbLiteral(theme.surfaces.control)},
            check: ${swiftRgbLiteral(theme.surfaces.check)},
            text: ${swiftRgbLiteral(theme.surfaces.text)},
            textSecondary: ${swiftRgbLiteral(theme.surfaces.textSecondary)},
            textTertiary: ${swiftRgbLiteral(theme.surfaces.textTertiary)}
        ),
        semantic: SemanticPalette(
            success: ${swiftRgbLiteral(theme.semantic.success)},
            warning: ${swiftRgbLiteral(theme.semantic.warning)},
            error: ${swiftRgbLiteral(theme.semantic.error)}
        ),
        priority: PriorityPalette(
            p1: ${swiftRgbLiteral(theme.priority.p1)},
            p2: ${swiftRgbLiteral(theme.priority.p2)},
            p3: ${swiftRgbLiteral(theme.priority.p3)},
            p4: ${swiftRgbLiteral(theme.priority.p4)}
        ),
        dueDate: DueDatePalette(
            overdue: ${swiftRgbLiteral(theme.dueDate.overdue)},
            today: ${swiftRgbLiteral(theme.dueDate.today)},
            tomorrow: ${swiftRgbLiteral(theme.dueDate.tomorrow)},
            thisWeek: ${swiftRgbLiteral(theme.dueDate.thisWeek)},
            later: ${swiftRgbLiteral(theme.dueDate.later)}
        )
    )`;
}

export function renderSwiftDesignTokens(palette: PaletteSpec): string {
  const swatchLines = palette.swatches.map(
    (swatch) => `        ColorSwatch(
            name: "${swatch.name}",
            label: "${swatch.label}",
            color: ${swiftRgbLiteral(swatch.hex)}
        ),`,
  );

  return `// Generated by ${GENERATOR_NAME} from presentation/palette.json. Do not edit by hand.

import Foundation

/// Compiled Studio Moss design tokens for Apple targets (pure Foundation, zero UI framework imports).
public enum FacetDesignTokens: Sendable {
    public struct RGBColor: Sendable, Equatable, Hashable {
        public let hex: String
        public let red: Double
        public let green: Double
        public let blue: Double
        public let alpha: Double

        public init(
            hex: String,
            red: Double,
            green: Double,
            blue: Double,
            alpha: Double = 1.0
        ) {
            self.hex = hex
            self.red = red
            self.green = green
            self.blue = blue
            self.alpha = alpha
        }
    }

    public struct ColorSwatch: Sendable, Equatable, Hashable, Identifiable {
        public let name: String
        public let label: String
        public let color: RGBColor

        public var id: String { name }

        public init(name: String, label: String, color: RGBColor) {
            self.name = name
            self.label = label
            self.color = color
        }
    }

    public struct GemPalette: Sendable, Equatable, Hashable {
        public let main: RGBColor
        public let light: RGBColor
        public let tileTop: RGBColor
        public let tileBottom: RGBColor

        public init(
            main: RGBColor,
            light: RGBColor,
            tileTop: RGBColor,
            tileBottom: RGBColor
        ) {
            self.main = main
            self.light = light
            self.tileTop = tileTop
            self.tileBottom = tileBottom
        }
    }

    public struct SurfacePalette: Sendable, Equatable, Hashable {
        public let canvas: RGBColor
        public let sidebar: RGBColor
        public let elevated: RGBColor
        public let separator: RGBColor
        public let control: RGBColor
        public let check: RGBColor
        public let text: RGBColor
        public let textSecondary: RGBColor
        public let textTertiary: RGBColor

        public init(
            canvas: RGBColor,
            sidebar: RGBColor,
            elevated: RGBColor,
            separator: RGBColor,
            control: RGBColor,
            check: RGBColor,
            text: RGBColor,
            textSecondary: RGBColor,
            textTertiary: RGBColor
        ) {
            self.canvas = canvas
            self.sidebar = sidebar
            self.elevated = elevated
            self.separator = separator
            self.control = control
            self.check = check
            self.text = text
            self.textSecondary = textSecondary
            self.textTertiary = textTertiary
        }
    }

    public struct SemanticPalette: Sendable, Equatable, Hashable {
        public let success: RGBColor
        public let warning: RGBColor
        public let error: RGBColor

        public init(success: RGBColor, warning: RGBColor, error: RGBColor) {
            self.success = success
            self.warning = warning
            self.error = error
        }
    }

    public struct PriorityPalette: Sendable, Equatable, Hashable {
        public let p1: RGBColor
        public let p2: RGBColor
        public let p3: RGBColor
        public let p4: RGBColor

        public init(p1: RGBColor, p2: RGBColor, p3: RGBColor, p4: RGBColor) {
            self.p1 = p1
            self.p2 = p2
            self.p3 = p3
            self.p4 = p4
        }
    }

    public struct DueDatePalette: Sendable, Equatable, Hashable {
        public let overdue: RGBColor
        public let today: RGBColor
        public let tomorrow: RGBColor
        public let thisWeek: RGBColor
        public let later: RGBColor

        public init(
            overdue: RGBColor,
            today: RGBColor,
            tomorrow: RGBColor,
            thisWeek: RGBColor,
            later: RGBColor
        ) {
            self.overdue = overdue
            self.today = today
            self.tomorrow = tomorrow
            self.thisWeek = thisWeek
            self.later = later
        }
    }

    public struct ThemePalette: Sendable, Equatable, Hashable {
        public let brand: RGBColor
        public let brandAction: RGBColor
        public let brandActionHover: RGBColor
        public let brandPill: RGBColor
        public let surfaces: SurfacePalette
        public let semantic: SemanticPalette
        public let priority: PriorityPalette
        public let dueDate: DueDatePalette

        public init(
            brand: RGBColor,
            brandAction: RGBColor,
            brandActionHover: RGBColor,
            brandPill: RGBColor,
            surfaces: SurfacePalette,
            semantic: SemanticPalette,
            priority: PriorityPalette,
            dueDate: DueDatePalette
        ) {
            self.brand = brand
            self.brandAction = brandAction
            self.brandActionHover = brandActionHover
            self.brandPill = brandPill
            self.surfaces = surfaces
            self.semantic = semantic
            self.priority = priority
            self.dueDate = dueDate
        }
    }

    public static let schemaVersion: Int = ${String(palette.schemaVersion)}
    public static let brandName = "${palette.brandName}"
    public static let priorityTintOpacity: Double = ${String(palette.priorityTintOpacity)}

    public static let gem = GemPalette(
        main: ${swiftRgbLiteral(palette.gem.main)},
        light: ${swiftRgbLiteral(palette.gem.light)},
        tileTop: ${swiftRgbLiteral(palette.gem.tileTop)},
        tileBottom: ${swiftRgbLiteral(palette.gem.tileBottom)}
    )

    public static let light = ${renderSwiftTheme(palette.light)}

    public static let dark = ${renderSwiftTheme(palette.dark)}

    public static let swatches: [ColorSwatch] = [
${swatchLines.join("\n")}
    ]

    public static func swatch(named rawName: String) -> ColorSwatch? {
        let normalized = rawName.trimmingCharacters(in: .whitespacesAndNewlines).lowercased()
        return swatches.first { $0.name == normalized }
    }
}
`;
}

function csharpRgbLiteral(hex: string): string {
  const { r, g, b } = parseHexRgb(hex);
  return `new("${hex}", ${String(r)}, ${String(g)}, ${String(b)})`;
}

function renderCSharpTheme(theme: ThemePaletteSpec): string {
  return `new(
        Brand: ${csharpRgbLiteral(theme.brand)},
        BrandAction: ${csharpRgbLiteral(theme.brandAction)},
        BrandActionHover: ${csharpRgbLiteral(theme.brandActionHover)},
        BrandPill: ${csharpRgbLiteral(theme.brandPill)},
        Surfaces: new(
            Canvas: ${csharpRgbLiteral(theme.surfaces.canvas)},
            Sidebar: ${csharpRgbLiteral(theme.surfaces.sidebar)},
            Elevated: ${csharpRgbLiteral(theme.surfaces.elevated)},
            Separator: ${csharpRgbLiteral(theme.surfaces.separator)},
            Control: ${csharpRgbLiteral(theme.surfaces.control)},
            Check: ${csharpRgbLiteral(theme.surfaces.check)},
            Text: ${csharpRgbLiteral(theme.surfaces.text)},
            TextSecondary: ${csharpRgbLiteral(theme.surfaces.textSecondary)},
            TextTertiary: ${csharpRgbLiteral(theme.surfaces.textTertiary)}
        ),
        Semantic: new(
            Success: ${csharpRgbLiteral(theme.semantic.success)},
            Warning: ${csharpRgbLiteral(theme.semantic.warning)},
            Error: ${csharpRgbLiteral(theme.semantic.error)}
        ),
        Priority: new(
            P1: ${csharpRgbLiteral(theme.priority.p1)},
            P2: ${csharpRgbLiteral(theme.priority.p2)},
            P3: ${csharpRgbLiteral(theme.priority.p3)},
            P4: ${csharpRgbLiteral(theme.priority.p4)}
        ),
        DueDate: new(
            Overdue: ${csharpRgbLiteral(theme.dueDate.overdue)},
            Today: ${csharpRgbLiteral(theme.dueDate.today)},
            Tomorrow: ${csharpRgbLiteral(theme.dueDate.tomorrow)},
            ThisWeek: ${csharpRgbLiteral(theme.dueDate.thisWeek)},
            Later: ${csharpRgbLiteral(theme.dueDate.later)}
        )
    )`;
}

export function renderCSharpDesignTokens(palette: PaletteSpec): string {
  const swatchLines = palette.swatches.map(
    (swatch) =>
      `        new("${swatch.name}", "${swatch.label}", ${csharpRgbLiteral(swatch.hex)}),`,
  );

  return `// <auto-generated />
// Generated by ${GENERATOR_NAME} from presentation/palette.json. Do not edit by hand.
#nullable enable

using System;
using System.CodeDom.Compiler;
using System.Collections.Generic;
using System.Linq;

namespace TaskNotes.Windows.Host;

/// <summary>An sRGB color token with canonical hex and 8-bit channel values.</summary>
/// <param name="Hex">Canonical 6-digit hexadecimal color string.</param>
/// <param name="Red">Red channel (0-255).</param>
/// <param name="Green">Green channel (0-255).</param>
/// <param name="Blue">Blue channel (0-255).</param>
/// <param name="Alpha">Alpha channel (0-255).</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetRgbColor(
    string Hex,
    byte Red,
    byte Green,
    byte Blue,
    byte Alpha = 255
);

/// <summary>A canonical named project, label, or filter color swatch.</summary>
/// <param name="Name">Protocol swatch key (for example, <c>charcoal</c> or <c>moss</c>).</param>
/// <param name="Label">Human-readable display name.</param>
/// <param name="Color">Resolved sRGB swatch color.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetColorSwatch(string Name, string Label, FacetRgbColor Color);

/// <summary>Studio Moss faceted pentagon gem artwork palette.</summary>
/// <param name="Main">Primary pentagon gem fill.</param>
/// <param name="Light">Top-right lit facet highlight.</param>
/// <param name="TileTop">Top gradient stop for the app icon tile.</param>
/// <param name="TileBottom">Bottom gradient stop for the app icon tile.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetGemPalette(
    FacetRgbColor Main,
    FacetRgbColor Light,
    FacetRgbColor TileTop,
    FacetRgbColor TileBottom
);

/// <summary>Theme surface and ink color tokens.</summary>
/// <param name="Canvas">Primary content canvas background.</param>
/// <param name="Sidebar">Navigation sidebar background.</param>
/// <param name="Elevated">Elevated card or popover surface.</param>
/// <param name="Separator">Hairline divider stroke.</param>
/// <param name="Control">Neutral control border and icon ink.</param>
/// <param name="Check">Checkmark ink on filled checkboxes.</param>
/// <param name="Text">Primary foreground ink.</param>
/// <param name="TextSecondary">Secondary metadata ink.</param>
/// <param name="TextTertiary">Tertiary subtle hint ink.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetSurfacePalette(
    FacetRgbColor Canvas,
    FacetRgbColor Sidebar,
    FacetRgbColor Elevated,
    FacetRgbColor Separator,
    FacetRgbColor Control,
    FacetRgbColor Check,
    FacetRgbColor Text,
    FacetRgbColor TextSecondary,
    FacetRgbColor TextTertiary
);

/// <summary>Semantic status colors.</summary>
/// <param name="Success">Positive confirmation color.</param>
/// <param name="Warning">Attention and upcoming caution color.</param>
/// <param name="Error">Overdue and destructive error color.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetSemanticPalette(
    FacetRgbColor Success,
    FacetRgbColor Warning,
    FacetRgbColor Error
);

/// <summary>Priority ring and label colors for P1 through P4.</summary>
/// <param name="P1">Urgent priority 1 color.</param>
/// <param name="P2">High priority 2 color.</param>
/// <param name="P3">Medium priority 3 color.</param>
/// <param name="P4">Default priority 4 color.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetPriorityPalette(
    FacetRgbColor P1,
    FacetRgbColor P2,
    FacetRgbColor P3,
    FacetRgbColor P4
);

/// <summary>Five-tier due-date badge colors.</summary>
/// <param name="Overdue">Past-due task date color.</param>
/// <param name="Today">Due-today date color.</param>
/// <param name="Tomorrow">Due-tomorrow date color.</param>
/// <param name="ThisWeek">Due-within-7-days date color.</param>
/// <param name="Later">Future date color beyond this week.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetDueDatePalette(
    FacetRgbColor Overdue,
    FacetRgbColor Today,
    FacetRgbColor Tomorrow,
    FacetRgbColor ThisWeek,
    FacetRgbColor Later
);

/// <summary>Complete light or dark Studio Moss theme palette.</summary>
/// <param name="Brand">Brand accent ink.</param>
/// <param name="BrandAction">Primary action button fill.</param>
/// <param name="BrandActionHover">Hovered primary action button fill.</param>
/// <param name="BrandPill">Active navigation pill tint.</param>
/// <param name="Surfaces">Surface and text ink roles.</param>
/// <param name="Semantic">Status feedback colors.</param>
/// <param name="Priority">Priority P1-P4 colors.</param>
/// <param name="DueDate">Five-tier due-date colors.</param>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public sealed record FacetThemePalette(
    FacetRgbColor Brand,
    FacetRgbColor BrandAction,
    FacetRgbColor BrandActionHover,
    FacetRgbColor BrandPill,
    FacetSurfacePalette Surfaces,
    FacetSemanticPalette Semantic,
    FacetPriorityPalette Priority,
    FacetDueDatePalette DueDate
);

/// <summary>Compiled Studio Moss design tokens for portable Windows host and presentation layers.</summary>
[GeneratedCode("${GENERATOR_NAME}", "${GENERATOR_VERSION}")]
public static class FacetDesignTokens
{
    /// <summary>Palette contract schema version.</summary>
    public const int SchemaVersion = ${String(palette.schemaVersion)};

    /// <summary>Canonical brand palette display name.</summary>
    public const string BrandName = "${palette.brandName}";

    /// <summary>Unchecked priority checkbox interior tint opacity.</summary>
    public const double PriorityTintOpacity = ${String(palette.priorityTintOpacity)};

    /// <summary>Faceted pentagon gem artwork colors.</summary>
    public static FacetGemPalette Gem { get; } =
        new(
            Main: ${csharpRgbLiteral(palette.gem.main)},
            Light: ${csharpRgbLiteral(palette.gem.light)},
            TileTop: ${csharpRgbLiteral(palette.gem.tileTop)},
            TileBottom: ${csharpRgbLiteral(palette.gem.tileBottom)}
        );

    /// <summary>Light appearance Studio Moss palette.</summary>
    public static FacetThemePalette Light { get; } = ${renderCSharpTheme(palette.light)};

    /// <summary>Dark appearance Studio Moss palette.</summary>
    public static FacetThemePalette Dark { get; } = ${renderCSharpTheme(palette.dark)};

    /// <summary>Canonical project, label, and filter swatches in display order.</summary>
    public static IReadOnlyList<FacetColorSwatch> Swatches { get; } =
    [
${swatchLines.join("\n")}
    ];

    /// <summary>Case-insensitive lookup table of canonical color swatches by protocol key.</summary>
    public static IReadOnlyDictionary<string, FacetColorSwatch> SwatchesByName { get; } =
        Swatches.ToDictionary(swatch => swatch.Name, StringComparer.OrdinalIgnoreCase);

    /// <summary>Look up a canonical swatch by protocol name, trimming surrounding whitespace.</summary>
    /// <param name="rawName">Raw swatch name from protocol metadata.</param>
    /// <returns>The matching canonical swatch, or <see langword="null"/> if unknown.</returns>
    public static FacetColorSwatch? FindSwatch(string? rawName)
    {
        if (string.IsNullOrWhiteSpace(rawName))
        {
            return null;
        }
        return SwatchesByName.TryGetValue(rawName.Trim(), out var swatch) ? swatch : null;
    }
}
`;
}

export async function runTool(
  cmd: readonly string[],
  cwd?: string,
): Promise<void> {
  const proc = Bun.spawn([...cmd], {
    cwd,
    stdout: "pipe",
    stderr: "pipe",
    windowsHide: true,
  });
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(proc.stdout).text(),
    new Response(proc.stderr).text(),
    proc.exited,
  ]);
  if (exitCode !== 0) {
    throw new Error(
      `Command failed (exit ${String(exitCode)}): ${cmd.join(" ")}\n${stderr || stdout}`,
    );
  }
}

export async function generateDesignTokens(
  protocolDir: string,
  root: string,
): Promise<{
  readonly webCssPath: string;
  readonly swiftTokensPath: string;
  readonly csharpTokensPath: string;
}> {
  const presentationDir = path.join(protocolDir, "presentation");
  const [palette, tokens] = await Promise.all([
    Bun.file(
      path.join(presentationDir, "palette.json"),
    ).json() as Promise<PaletteSpec>,
    Bun.file(
      path.join(presentationDir, "tokens.json"),
    ).json() as Promise<TokensSpec>,
  ]);

  const webCssPath = path.join(
    root,
    "packages/tasknotes-web/src/ui/generated-tokens.css",
  );
  const macosRoot = path.join(root, "packages/tasknotes-macos");
  const swiftTokensPath = path.join(
    macosRoot,
    "Sources/TaskNotesKit/Generated/FacetDesignTokens.swift",
  );
  const windowsRoot = path.join(root, "packages/tasknotes-windows");
  const csharpTokensPath = path.join(
    windowsRoot,
    "src/TaskNotes.Windows.Host/Generated/FacetDesignTokens.cs",
  );

  await Promise.all([
    mkdir(path.dirname(webCssPath), { recursive: true }),
    mkdir(path.dirname(swiftTokensPath), { recursive: true }),
    mkdir(path.dirname(csharpTokensPath), { recursive: true }),
  ]);

  const rawCss = renderWebTokensCss(palette, tokens);
  const rawSwift = renderSwiftDesignTokens(palette);
  const rawCSharp = renderCSharpDesignTokens(palette);

  const tempDir = await mkdtemp(path.join(os.tmpdir(), "facet-tokens-"));
  try {
    const tempCssPath = path.join(tempDir, "generated-tokens.css");
    const tempSwiftPath = path.join(tempDir, "FacetDesignTokens.swift");
    await Promise.all([
      Bun.write(tempCssPath, rawCss),
      Bun.write(tempSwiftPath, rawSwift),
    ]);

    await runTool(
      ["bunx", "--no-install", "oxfmt", "--write", tempCssPath],
      root,
    );

    const xcrunBin = Bun.which("xcrun");
    if (xcrunBin !== null) {
      const swiftFormatConfig = path.join(macosRoot, ".swift-format");
      await runTool([
        xcrunBin,
        "swift-format",
        "format",
        "--in-place",
        "--configuration",
        swiftFormatConfig,
        tempSwiftPath,
      ]);
    }

    const [finalCss, finalSwift] = await Promise.all([
      Bun.file(tempCssPath).text(),
      Bun.file(tempSwiftPath).text(),
    ]);

    await Promise.all([
      writeFileIfChanged(webCssPath, finalCss),
      writeFileIfChanged(swiftTokensPath, finalSwift),
      writeFileIfChanged(csharpTokensPath, rawCSharp),
    ]);
  } finally {
    await rm(tempDir, { recursive: true, force: true });
  }

  return { webCssPath, swiftTokensPath, csharpTokensPath };
}
