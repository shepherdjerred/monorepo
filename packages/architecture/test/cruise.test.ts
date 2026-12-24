import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import {
  assertArchitectureFixtures,
  checkArchitecture,
  cruiseArchitectureFixtures,
} from "#src/cruise.ts";

/**
 * Every case here builds a throwaway package in a temp directory. Nothing in
 * this suite reads or writes the repository it runs from.
 */
let packageRoot = "";

async function write(relativePath: string, contents: string): Promise<void> {
  const absolute = path.join(packageRoot, relativePath);
  await mkdir(path.join(absolute, ".."), { recursive: true });
  await writeFile(absolute, contents, "utf8");
}

const domainIsPure = {
  name: "domain-is-pure",
  comment: "the domain must be usable without a transport",
  from: "domain",
  to: ["server"],
};

beforeEach(async () => {
  // realpath matters: on macOS the temp directory is reached through a
  // symlink, and dependency-cruiser reports realpaths — a symlinked baseDir
  // makes every module path absolute and silently unmatched by any rule.
  packageRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "architecture-test-")),
  );
  await write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: {
        module: "esnext",
        moduleResolution: "bundler",
        target: "esnext",
        allowImportingTsExtensions: true,
        noEmit: true,
      },
    }),
  );
  await write("src/domain/rules.ts", "export const rule = 1;\n");
  await write("src/server/http.ts", "export const serve = 1;\n");
});

afterEach(async () => {
  await rm(packageRoot, { recursive: true, force: true });
});

describe("checkArchitecture", () => {
  it("refuses to pass when the cruise inspected nothing", async () => {
    await rm(path.join(packageRoot, "src"), { recursive: true });
    await mkdir(path.join(packageRoot, "src"));
    await expect(
      checkArchitecture({ packageRoot, definition: {} }),
    ).rejects.toThrow(/pass vacuously/u);
  });

  it("fails a runtime import cycle and names both ends of it", async () => {
    await write(
      "src/domain/rules.ts",
      'import { serve } from "../server/http.ts";\n\nexport const rule = serve;\n',
    );
    await write(
      "src/server/http.ts",
      'import { rule } from "../domain/rules.ts";\n\nexport const serve = () => rule;\n',
    );

    const result = await checkArchitecture({ packageRoot, definition: {} });

    expect(result.errorCount).toBeGreaterThan(0);
    expect(result.report).toContain("no-circular");
    expect(result.report).toContain("src/domain/rules.ts");
    expect(result.report).toContain("src/server/http.ts");
  });

  it("passes a cycle whose closing edge is deferred behind an await import", async () => {
    await write(
      "src/domain/rules.ts",
      'export async function rule() {\n  const { serve } = await import("../server/http.ts");\n  return serve();\n}\n',
    );
    await write(
      "src/server/http.ts",
      'import { rule } from "../domain/rules.ts";\n\nexport const serve = () => rule;\n',
    );

    const result = await checkArchitecture({ packageRoot, definition: {} });

    expect(result.errorCount).toBe(0);
    expect(result.report).toBe("");
  });

  it("still fails a boundary crossed by a deferred import", async () => {
    // Deferring changes *when* the edge resolves, not whether the layer
    // depends on the other. Only `no-circular` cares about eagerness.
    await write(
      "src/domain/rules.ts",
      'export async function rule() {\n  const { serve } = await import("../server/http.ts");\n  return serve;\n}\n',
    );

    const result = await checkArchitecture({
      packageRoot,
      definition: { boundaries: [domainIsPure] },
    });

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain("domain-is-pure");
  });

  it("fails a layer boundary and explains why the boundary exists", async () => {
    await write(
      "src/domain/rules.ts",
      'import { serve } from "../server/http.ts";\n\nexport const rule = serve;\n',
    );

    const result = await checkArchitecture({
      packageRoot,
      definition: { boundaries: [domainIsPure] },
    });

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain("domain-is-pure");
    expect(result.report).toContain(domainIsPure.comment);
  });
});

describe("cruiseArchitectureFixtures", () => {
  beforeEach(async () => {
    await write(
      "architecture-fixtures/domain-imports-server.ts",
      'import "../src/server/http.ts";\n\nexport const illegal = true;\n',
    );
  });

  it("reports the derived fixture rule for a covered boundary", async () => {
    const result = await cruiseArchitectureFixtures({
      packageRoot,
      definition: { boundaries: [domainIsPure] },
    });

    expect(result.fixtureFiles).toEqual(["domain-imports-server.ts"]);
    expect(result.violatedRuleNames).toEqual(["negative-domain-is-pure"]);
    expect(result.errorCount).toBe(1);
  });

  it("asserts the complete fixture contract", async () => {
    await expect(
      assertArchitectureFixtures({
        packageRoot,
        definition: { boundaries: [domainIsPure] },
      }),
    ).resolves.toBeUndefined();
  });

  it("refuses a boundary that has no negative fixture", async () => {
    await expect(
      cruiseArchitectureFixtures({
        packageRoot,
        definition: {
          boundaries: [
            domainIsPure,
            {
              name: "client-is-not-server",
              comment: "the browser bundle must not ship server code",
              from: "client",
              to: ["server"],
            },
          ],
        },
      }),
    ).rejects.toThrow(/has no negative fixture/u);
  });

  it("refuses a fixture that proves no boundary", async () => {
    await write(
      "architecture-fixtures/server-imports-domain.ts",
      'import "../src/domain/rules.ts";\n\nexport const stray = true;\n',
    );

    await expect(
      cruiseArchitectureFixtures({
        packageRoot,
        definition: { boundaries: [domainIsPure] },
      }),
    ).rejects.toThrow(/does not match any boundary/u);
  });

  it("refuses to run for a package that declares no boundaries", async () => {
    await expect(
      cruiseArchitectureFixtures({ packageRoot, definition: {} }),
    ).rejects.toThrow(/declares no layer boundaries/u);
  });
});

describe("owners", () => {
  const owner = {
    name: "store-at-the-root",
    comment: "only the composition root may build the store",
    module: "infrastructure/store",
    allowedFrom: ["main"],
  };
  const importStore = 'import "../infrastructure/store.ts";\n';

  async function check(override: Record<string, unknown> = {}) {
    return checkArchitecture({
      packageRoot,
      definition: { owners: [{ ...owner, ...override }] },
    });
  }

  beforeEach(async () => {
    await write(
      "src/infrastructure/store.ts",
      "export const store = 1;\nexport type Store = typeof store;\n",
    );
    await write(
      "src/infrastructure/store.test.ts",
      'import { store } from "./store.ts";\n\nexport const own = store;\n',
    );
    await write("src/main.ts", 'import "./infrastructure/store.ts";\n');
  });

  it("passes the allowed importer and the module's own test", async () => {
    const result = await check();

    expect(result.report).toBe("");
    expect(result.errorCount).toBe(0);
  });

  it("fails one importer outside the list and explains why", async () => {
    await write("src/server/http.ts", importStore);

    const result = await check();

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain(
      "store-at-the-root: src/server/http.ts -> src/infrastructure/store.ts",
    );
    expect(result.report).toContain(owner.comment);
  });

  it.each([
    ["a type import", 'import type { Store } from "./store.ts";\n'],
    ["a re-export", 'export { store } from "./store.ts";\n'],
    ["a deferred import", 'export const load = () => import("./store.ts");\n'],
  ])("fails %s from a sibling with a longer name", async (_case, contents) => {
    await write("src/infrastructure/store-context.ts", contents);

    const result = await check();

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain("src/infrastructure/store-context.ts");
  });

  it("does not own a sibling with a longer name", async () => {
    await write(
      "src/infrastructure/store-context.ts",
      "export const context = 1;\n",
    );
    await write(
      "src/server/http.ts",
      'import "../infrastructure/store-context.ts";\n',
    );

    const result = await check();

    expect(result.errorCount).toBe(0);
  });

  it("covers every file of an owned directory", async () => {
    await write("src/server/http.ts", importStore);

    const result = await check({ module: "infrastructure" });

    expect(result.errorCount).toBe(1);
  });

  it("holds tests elsewhere to the rule unless they are exempt", async () => {
    await write("src/server/http.test.ts", importStore);

    const enforced = await check();
    const exempt = await check({ tests: "exempt" });

    expect(enforced.errorCount).toBe(1);
    expect(exempt.errorCount).toBe(0);
  });

  it("proves the rule with a negative fixture", async () => {
    await write(
      "architecture-fixtures/owned-store-at-the-root-from-elsewhere.ts",
      'import "../src/infrastructure/store.ts";\n',
    );

    const definition = { owners: [owner] };
    const result = await cruiseArchitectureFixtures({
      packageRoot,
      definition,
    });

    expect(result.violatedRuleNames).toEqual(["negative-store-at-the-root"]);
    expect(result.errorCount).toBe(1);
    await expect(
      assertArchitectureFixtures({ packageRoot, definition }),
    ).resolves.toBeUndefined();
  });

  it("rejects a fixture that no longer reaches the owned module", async () => {
    await write(
      "architecture-fixtures/owned-store-at-the-root-from-elsewhere.ts",
      'import "../src/infrastructure/renamed.ts";\n',
    );

    await expect(
      assertArchitectureFixtures({
        packageRoot,
        definition: { owners: [owner] },
      }),
    ).rejects.toThrow(/expected negative-store-at-the-root/u);
  });

  it("refuses an owner that has no negative fixture", async () => {
    await write(
      "architecture-fixtures/domain-imports-server.ts",
      'import "../src/server/http.ts";\n',
    );

    await expect(
      cruiseArchitectureFixtures({
        packageRoot,
        definition: { boundaries: [domainIsPure], owners: [owner] },
      }),
    ).rejects.toThrow(
      'owner "store-at-the-root" has no negative fixture; add architecture-fixtures/owned-store-at-the-root-<what-it-does>.ts',
    );
  });
});

describe("several source roots", () => {
  const sourceRoots = ["tests", "tools"];

  async function check(rules: Record<string, unknown> = {}) {
    return checkArchitecture({
      packageRoot,
      definition: { sourceRoots, ...rules },
    });
  }

  beforeEach(async () => {
    await write(
      "tools/run.ts",
      'import { boot } from "../tests/e2e/server.ts";\n\nexport const run = boot;\n',
    );
    await write("tests/e2e/server.ts", "export const boot = 1;\n");
  });

  it("counts the modules of every root and nothing outside them", async () => {
    const result = await check();

    expect(result.errorCount).toBe(0);
    expect(result.modulesCruised).toBe(2);
  });

  it("fails a cycle that crosses two roots, which neither root shows alone", async () => {
    await write(
      "tests/e2e/server.ts",
      'import { run } from "../../tools/run.ts";\n\nexport const boot = () => run;\n',
    );

    const result = await check();
    const alone = await Promise.all(
      sourceRoots.map((sourceRoot) =>
        checkArchitecture({ packageRoot, definition: { sourceRoot } }),
      ),
    );

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain("no-circular");
    expect(result.report).toContain("tools/run.ts");
    expect(result.report).toContain("tests/e2e/server.ts");
    expect(alone.map(({ errorCount }) => errorCount)).toEqual([0, 0]);
  });

  it("fails a boundary between two roots", async () => {
    const result = await check({
      boundaries: [
        {
          name: "tools-without-tests",
          comment: "why",
          from: "tools",
          to: ["tests/e2e"],
        },
      ],
    });

    expect(result.errorCount).toBe(1);
    expect(result.report).toContain(
      "tools-without-tests: tools/run.ts -> tests/e2e/server.ts",
    );
  });

  it("holds every root to an owner, except where it allows the importer", async () => {
    const owner = {
      name: "server-at-the-harness",
      comment: "why",
      module: "tests/e2e/server",
    };

    const refused = await check({ owners: [owner] });
    const allowed = await check({
      owners: [{ ...owner, allowedFrom: ["tools/run"] }],
    });

    expect(refused.errorCount).toBe(1);
    expect(allowed.errorCount).toBe(0);
  });

  it("proves a boundary between two roots with a negative fixture", async () => {
    await write(
      "architecture-fixtures/tools-imports-tests.ts",
      'import "../tests/e2e/server.ts";\n',
    );

    await expect(
      assertArchitectureFixtures({
        packageRoot,
        definition: {
          sourceRoots,
          boundaries: [
            {
              name: "tools-without-tests",
              comment: "why",
              from: "tools",
              to: ["tests"],
            },
          ],
        },
      }),
    ).resolves.toBeUndefined();
  });

  it("refuses a listed root that is missing", async () => {
    await expect(
      check({ sourceRoots: [...sourceRoots, "renamed"] }),
    ).rejects.toThrow(/source root does not exist: .*renamed/u);
  });

  it("refuses a listed root that holds no module, even when others do", async () => {
    // A JSON file reached through an import is in the graph but has no imports
    // of its own, so it does not count as coverage.
    await write("data/pins.json", "{}\n");
    await write("tools/pins.ts", 'import "../data/pins.json";\n');

    await expect(
      check({ sourceRoots: [...sourceRoots, "data"] }),
    ).rejects.toThrow(/no modules under .*data; .*pass vacuously/u);
  });

  it("skips a Python virtualenv", async () => {
    await write("tools/.venv/lib/a.js", 'import "./b.js";\n');
    await write("tools/.venv/lib/b.js", 'import "./a.js";\n');

    const result = await check();

    expect(result.errorCount).toBe(0);
    expect(result.modulesCruised).toBe(2);
  });
});
