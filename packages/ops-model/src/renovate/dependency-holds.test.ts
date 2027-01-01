import { describe, expect, test } from "vitest";
import {
  DEPENDENCY_HOLDS,
  findDependencyHold,
  isInapplicableAdvisory,
} from "./dependency-holds.ts";

describe("dependency-holds", () => {
  test("parses committed holds with unique canonical package names", () => {
    expect(DEPENDENCY_HOLDS.length).toBeGreaterThan(0);
    const names = DEPENDENCY_HOLDS.map((hold) =>
      hold.packageName.toLowerCase(),
    );
    expect(new Set(names).size).toBe(names.length);
  });

  test("matches canonical package names and aliases case-insensitively", () => {
    expect(findDependencyHold("github:php/frankenphp")?.heldAt).toBe("1.13.6");
    expect(findDependencyHold("PHP/FRANKENPHP")?.heldAt).toBe("1.13.6");
    expect(findDependencyHold("recyclarr/recyclarr")).toBeUndefined();
    expect(
      findDependencyHold("com.android.tools.build:gradle"),
    ).toBeUndefined();
    expect(findDependencyHold("nonexistent-package")).toBeUndefined();
  });

  test("identifies explicitly inapplicable advisories on held packages", () => {
    expect(isInapplicableAdvisory("hono", "GHSA-p6xx-57qc-3wxr")).toBe(true);
    expect(isInapplicableAdvisory("HONO", "ghsa-p6xx-57qc-3wxr")).toBe(true);
    expect(isInapplicableAdvisory("hono", "CVE-2026-999999")).toBe(false);
    expect(isInapplicableAdvisory("other-package", "GHSA-p6xx-57qc-3wxr")).toBe(
      false,
    );
  });
});
