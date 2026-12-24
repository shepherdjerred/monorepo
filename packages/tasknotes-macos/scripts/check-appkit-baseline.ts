import path from "node:path";
import { isDeepStrictEqual } from "node:util";

const sourcePath =
  "Sources/TaskNotesFacetUI/Presentation/FacetWindowCloseGuard.swift";
const declarations = [
  "func customWindowsToEnterFullScreen(for window: NSWindow) -> [NSWindow]? {",
  "func customWindowsToEnterFullScreen(for window: NSWindow, on screen: NSScreen)",
  "func customWindowsToExitFullScreen(for window: NSWindow) -> [NSWindow]? {",
  "func previewRepresentableActivityItems(for window: NSWindow)",
];

/** The baseline admits external protocol syntax, never ordinary optional collections. */
export function validateAppKitBaseline(
  baseline: unknown,
  source: string,
): void {
  if (!Array.isArray(baseline) || baseline.length !== declarations.length) {
    throw new Error(
      "AppKit baseline must contain exactly four protocol declarations",
    );
  }
  const lines = source.split("\n");
  const expected = declarations.map((declaration) => {
    const declarationIndex = lines.findIndex(
      (line) => line.trim() === declaration,
    );
    if (declarationIndex === -1)
      throw new Error(`Missing AppKit declaration: ${declaration}`);
    const lineIndex = declaration.includes("->")
      ? declarationIndex
      : declarationIndex + 1;
    const text = lines[lineIndex];
    if (text === undefined || !text.includes("]?"))
      throw new Error("AppKit return type changed");
    return {
      text,
      violation: {
        reason: "Prefer empty collection over optional collection",
        ruleName: "Discouraged Optional Collection",
        ruleIdentifier: "discouraged_optional_collection",
        ruleDescription: "Prefer empty collection over optional collection",
        severity: "error",
        location: {
          line: lineIndex + 1,
          file: sourcePath,
          character: text.indexOf("[") + 1,
        },
      },
    };
  });
  if (!isDeepStrictEqual(baseline, expected)) {
    throw new Error(
      "AppKit baseline differs from the four approved protocol signatures",
    );
  }
}

export const sharedConfigurationPath = Bun.fileURLToPath(
  import.meta.resolve("@shepherdjerred/swift-config/swiftlint.base.yml"),
);

/** The entries of one top-level list in a SwiftLint configuration. */
function ruleList(configuration: string, key: string): string {
  return configuration.split(`\n${key}:`)[1]?.split(/^[A-Z_]\w*:/im)[0] ?? "";
}

/** The tree's configuration and the shared one it inherits, checked together. */
export function validateAppKitConfiguration(
  configuration: string,
  shared: string,
): void {
  if (!/^baseline: \.swiftlint-appkit-baseline\.json$/m.test(configuration)) {
    throw new Error("SwiftLint must use only the approved AppKit baseline");
  }
  if (
    !/^parent_config: \.\.\/swift-config\/\.swiftlint\.base\.yml$/m.test(
      configuration,
    )
  ) {
    throw new Error("SwiftLint must inherit the shared configuration");
  }
  const entry = /^\s*- discouraged_optional_collection\s*$/m;
  if (
    entry.test(ruleList(configuration, "disabled_rules")) ||
    entry.test(ruleList(shared, "disabled_rules")) ||
    !entry.test(ruleList(shared, "opt_in_rules"))
  ) {
    throw new Error(
      "Ordinary optional collections must retain their strict SwiftLint rule",
    );
  }
}

export async function checkAppKitBaseline(root: string): Promise<void> {
  validateAppKitConfiguration(
    await Bun.file(path.resolve(root, ".swiftlint.yml")).text(),
    await Bun.file(sharedConfigurationPath).text(),
  );
  const baseline: unknown = await Bun.file(
    path.resolve(root, ".swiftlint-appkit-baseline.json"),
  ).json();
  validateAppKitBaseline(
    baseline,
    await Bun.file(path.resolve(root, sourcePath)).text(),
  );
}

if (import.meta.main)
  await checkAppKitBaseline(path.resolve(import.meta.dir, ".."));
