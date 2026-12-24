import path from "node:path";
import { describe, expect, test } from "vitest";
import {
  checkAppKitBaseline,
  sharedConfigurationPath,
  validateAppKitBaseline,
  validateAppKitConfiguration,
} from "./check-appkit-baseline.ts";

const root = path.resolve(import.meta.dir, "..");
const baseline: unknown = await Bun.file(
  path.resolve(root, ".swiftlint-appkit-baseline.json"),
).json();
const source = await Bun.file(
  path.resolve(
    root,
    "Sources/TaskNotesFacetUI/Presentation/FacetWindowCloseGuard.swift",
  ),
).text();

describe("external AppKit protocol baseline", () => {
  test("keeps the ordinary optional-collection rule enabled outside the protocol baseline", async () => {
    const configuration = await Bun.file(
      path.resolve(root, ".swiftlint.yml"),
    ).text();
    const shared = await Bun.file(sharedConfigurationPath).text();
    expect(() =>
      validateAppKitConfiguration(
        `${configuration}\ndisabled_rules:\n  - discouraged_optional_collection\n`,
        shared,
      ),
    ).toThrow("strict SwiftLint");
    expect(() =>
      validateAppKitConfiguration(
        configuration,
        shared.replace(
          "\ndisabled_rules:",
          "\ndisabled_rules:\n  - discouraged_optional_collection",
        ),
      ),
    ).toThrow("strict SwiftLint");
    expect(() =>
      validateAppKitConfiguration(
        configuration,
        shared.replace("  - discouraged_optional_collection", ""),
      ),
    ).toThrow("strict SwiftLint");
    expect(() =>
      validateAppKitConfiguration(
        configuration.replace(/^parent_config:.*$/m, ""),
        shared,
      ),
    ).toThrow("shared configuration");
  });
  test("admits only the current four externally imposed signatures", async () => {
    await expect(checkAppKitBaseline(root)).resolves.toBeUndefined();
    expect(() => validateAppKitBaseline([], source)).toThrow("exactly four");
    expect(() =>
      validateAppKitBaseline(
        baseline,
        source.replace("[NSWindow]?", "[NSWindow]"),
      ),
    ).toThrow();
  });

  test("rejects baseline growth, other rules and unrelated file paths", () => {
    if (!Array.isArray(baseline))
      throw new TypeError("Expected official SwiftLint array baseline");
    expect(() =>
      validateAppKitBaseline([...baseline, baseline[0]], source),
    ).toThrow();
    const replacements: readonly (readonly [string, string])[] = [
      ["discouraged_optional_collection", "force_unwrapping"],
      ["FacetWindowCloseGuard.swift", "OrdinaryModel.swift"],
    ];
    for (const [before, after] of replacements) {
      const changed: unknown = JSON.parse(
        JSON.stringify(baseline).replaceAll(before, after),
      );
      expect(() => validateAppKitBaseline(changed, source)).toThrow(
        "approved protocol",
      );
    }
  });
});
