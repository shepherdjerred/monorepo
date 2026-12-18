import path from "node:path";
import { expect, test } from "vitest";

const dotfilesRoot = path.resolve(import.meta.dir, "..");

test("oxlint-run scripts avoid ** globs and dotfiles lints the whole workspace", async () => {
  const rawPkg: unknown = await Bun.file(
    path.join(dotfilesRoot, "package.json"),
  ).json();
  if (typeof rawPkg !== "object" || rawPkg === null || Array.isArray(rawPkg)) {
    throw new Error("Expected packages/dotfiles/package.json to be an object");
  }
  const pkgMap = new Map(Object.entries(rawPkg));
  const rawScripts = pkgMap.get("scripts");
  if (
    typeof rawScripts !== "object" ||
    rawScripts === null ||
    Array.isArray(rawScripts)
  ) {
    throw new Error("Expected packages/dotfiles/package.json scripts object");
  }
  for (const [name, command] of Object.entries(rawScripts)) {
    if (typeof command !== "string" || !command.includes("oxlint-run")) {
      continue;
    }
    expect(
      command,
      `script ${name} must not use ** globs in oxlint-run`,
    ).not.toMatch(/\boxlint-run\b[^&|;]*\*\*/);
  }
  const scriptsMap = new Map(Object.entries(rawScripts));
  const lintScript = scriptsMap.get("lint");
  expect(typeof lintScript).toBe("string");
  // `.` reaches top-level scripts/*.ts without a shell glob; the root
  // compliance check requires every oxlint-run target to be exactly `.`.
  expect(String(lintScript).split(/\s+/)).toContain(".");
});
