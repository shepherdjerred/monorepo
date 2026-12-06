import { test, expect, describe } from "vitest";
import { PACKAGES, resolvePackage } from "#lib/screenshot/catalog.ts";
import { repoRoot } from "#lib/deployed/git.ts";

describe("screenshot package registry", () => {
  test("aliases are unique", () => {
    const aliases = PACKAGES.map((p) => p.alias);
    expect(new Set(aliases).size).toBe(aliases.length);
  });

  test("every cwd exists on disk", async () => {
    const root = await repoRoot();
    if (root === null) {
      throw new Error("not inside the monorepo (git rev-parse failed)");
    }
    for (const entry of PACKAGES) {
      const exists = await Bun.file(
        `${root}/${entry.cwd}/package.json`,
      ).exists();
      expect(exists).toBe(true);
    }
  });

  test("every devCommand's `bun run <script>` exists in that package's package.json", async () => {
    const root = await repoRoot();
    if (root === null) {
      throw new Error("not inside the monorepo (git rev-parse failed)");
    }
    for (const entry of PACKAGES) {
      const [runner, runSubcommand, script] = entry.devCommand;
      expect(runner).toBe("bun");
      expect(runSubcommand).toBe("run");
      if (script === undefined) {
        throw new Error(`${entry.alias}: devCommand is missing a script name`);
      }

      const pkgJsonPath = `${root}/${entry.cwd}/package.json`;
      const pkgJson: unknown = await Bun.file(pkgJsonPath).json();
      const scripts =
        typeof pkgJson === "object" &&
        pkgJson !== null &&
        "scripts" in pkgJson &&
        typeof pkgJson.scripts === "object" &&
        pkgJson.scripts !== null
          ? pkgJson.scripts
          : {};
      expect(Object.keys(scripts)).toContain(script);

      for (const extraCommand of [entry.buildCommand, entry.previewCommand]) {
        if (extraCommand === undefined) continue;
        const [extraRunner, extraSub, extraScript] = extraCommand;
        expect(extraRunner).toBe("bun");
        expect(extraSub).toBe("run");
        if (extraScript === undefined) {
          throw new Error(`${entry.alias}: command is missing a script name`);
        }
        expect(Object.keys(scripts)).toContain(extraScript);
      }
    }
  });

  test("every Astro entry defines buildCommand and previewCommand", () => {
    const astroEntries = PACKAGES.filter(
      (entry) => entry.devRunner === "astro",
    );
    expect(astroEntries.length).toBeGreaterThanOrEqual(8);
    for (const entry of astroEntries) {
      expect(entry.buildCommand).toEqual(["bun", "run", "build"]);
      expect(entry.previewCommand).toEqual(["bun", "run", "preview"]);
    }
  });

  test("resolvePackage throws a helpful error for an unknown alias", () => {
    expect(() => resolvePackage("does-not-exist")).toThrow(/Unknown package/);
  });

  test("resolvePackage returns the matching entry", () => {
    expect(resolvePackage("scout-app").alias).toBe("scout-app");
    expect(resolvePackage("streambot")).toMatchObject({
      alias: "streambot",
      cwd: "packages/streambot",
      devCommand: ["bun", "run", "preview:web"],
      devRunner: "port-env",
      expectedPort: 5188,
      defaultRoute: "/",
      requiresAuth: "streambot-preview-login",
    });
    expect(resolvePackage("alert-dashboard")).toMatchObject({
      alias: "alert-dashboard",
      cwd: "packages/alert-dashboard",
      devCommand: ["bun", "run", "dev:fixture"],
      devRunner: "hub-dev-fixture",
      expectedPort: 7342,
      defaultRoute: "/",
      readyPath: "/api/v1/summary",
    });
    expect(resolvePackage("docs-wiki")).toMatchObject({
      alias: "docs-wiki",
      cwd: "packages/docs/wiki",
      devCommand: ["bun", "run", "dev"],
      buildCommand: ["bun", "run", "build"],
      previewCommand: ["bun", "run", "preview"],
      devRunner: "astro",
      expectedPort: 4321,
      defaultRoute: "/",
    });
    expect(resolvePackage("ts-mc-docs")).toMatchObject({
      alias: "ts-mc-docs",
      cwd: "packages/ts-mc-docs",
      devCommand: ["bun", "run", "dev"],
      buildCommand: ["bun", "run", "build"],
      previewCommand: ["bun", "run", "preview"],
      devRunner: "astro",
      expectedPort: 4321,
      defaultRoute: "/",
    });
    expect(resolvePackage("landing-pages")).toMatchObject({
      alias: "landing-pages",
      cwd: "packages/landing-pages",
      devCommand: ["bun", "run", "dev"],
      buildCommand: ["bun", "run", "build"],
      previewCommand: ["bun", "run", "preview"],
      devRunner: "astro",
      expectedPort: 4321,
      defaultRoute: "/",
    });
  });
});
