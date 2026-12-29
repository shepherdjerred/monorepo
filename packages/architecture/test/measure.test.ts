import { mkdtemp, mkdir, realpath, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { cruiseModuleGraph, requireTypeScriptExtractor } from "#src/measure.ts";

let packageRoot = "";

async function write(relativePath: string, contents: string): Promise<void> {
  const absolute = path.join(packageRoot, relativePath);
  await mkdir(path.dirname(absolute), { recursive: true });
  await writeFile(absolute, contents, "utf8");
}

beforeEach(async () => {
  // dependency-cruiser reports realpaths, and macOS's temp directory is a
  // symlink.
  packageRoot = await realpath(
    await mkdtemp(path.join(tmpdir(), "architecture-measure-")),
  );
  await write(
    "tsconfig.json",
    JSON.stringify({
      compilerOptions: { module: "esnext", moduleResolution: "bundler" },
    }),
  );
});

afterEach(async () => {
  await rm(packageRoot, { recursive: true, force: true });
});

describe("cruiseModuleGraph", () => {
  const testFileSuffix = /\.(?:test|spec)\.ts$/u.source;

  it("keeps a test as evidence when it is the only module", async () => {
    await write("src/only.test.ts", "export {};\n");
    const options = { packageRoot, definition: {} };
    expect(
      await cruiseModuleGraph({ ...options, testFileSuffix }),
    ).toStrictEqual(await cruiseModuleGraph(options));
  });

  it("can omit tests without dropping source below a test-named directory", async () => {
    await write(
      "src/example.test.ts/real.ts",
      'import type { T } from "../types.ts";\nexport type A = T;\n',
    );
    await write("src/types.ts", "export type T = 1;\n");
    await write("src/run.spec.ts", 'import "./example.test.ts/real.ts";\n');
    const options = { packageRoot, definition: {} };
    const full = await cruiseModuleGraph(options);
    expect(full.modules).toContain("src/run.spec.ts");
    const source = await cruiseModuleGraph({ ...options, testFileSuffix });
    expect(source).toStrictEqual({
      modules: ["src/example.test.ts/real.ts", "src/types.ts"],
      edges: [["src/example.test.ts/real.ts", "src/types.ts"]],
    });
  });

  it("counts value, type, dynamic and re-export edges once per pair", async () => {
    await write(
      "src/a.ts",
      [
        'import { b } from "./b.ts";',
        'import type { B } from "./b.ts";',
        'import type { C } from "./c.ts";',
        "export const a: B | C = b;",
      ].join("\n"),
    );
    await write(
      "src/b.ts",
      'export type B = 1;\nexport const b = 1;\nexport const load = () => import("./d.ts");\n',
    );
    await write("src/c.ts", 'export type C = 1;\nexport * from "./d.ts";\n');
    await write(
      "src/d.ts",
      'import { join } from "node:path";\nimport { client } from "./generated/client.ts";\nexport const d = [join, client];\n',
    );
    await write("other/outside.ts", "export const outside = 1;\n");
    await write("src/generated/client.ts", "export const client = 1;\n");

    const graph = await cruiseModuleGraph({ packageRoot, definition: {} });

    expect(graph.modules).toEqual([
      "src/a.ts",
      "src/b.ts",
      "src/c.ts",
      "src/d.ts",
    ]);
    expect(graph.edges.map((edge) => edge.join(" -> ")).sort()).toEqual([
      "src/a.ts -> src/b.ts",
      "src/a.ts -> src/c.ts",
      "src/b.ts -> src/d.ts",
      "src/c.ts -> src/d.ts",
    ]);
  });

  it("measures the declared source root", async () => {
    await write("client/a.ts", "export const a = 1;\n");
    await write("src/b.ts", "export const b = 1;\n");
    const graph = await cruiseModuleGraph({
      packageRoot,
      definition: { sourceRoot: "client" },
    });
    expect(graph).toEqual({ modules: ["client/a.ts"], edges: [] });
  });

  it("measures several source roots as one graph", async () => {
    await write(
      "tools/a.ts",
      'import { b } from "../tests/b.ts";\nexport const a = b;\n',
    );
    await write(
      "tests/b.ts",
      'import { side } from "../src/side.ts";\nexport const b = side;\n',
    );
    await write("src/side.ts", "export const side = 1;\n");
    await write("tools/.venv/lib/c.js", "export const c = 1;\n");
    const measure = async (...sourceRoots: string[]) =>
      cruiseModuleGraph({ packageRoot, definition: { sourceRoots } });

    expect(await measure("tests", "tools")).toEqual({
      modules: ["tests/b.ts", "tools/a.ts"],
      edges: [["tools/a.ts", "tests/b.ts"]],
    });
    await expect(measure("tests", "tools", "gone")).rejects.toThrow(
      "source root does not exist",
    );
    await mkdir(path.join(packageRoot, "empty"));
    await expect(measure("tests", "tools", "empty")).rejects.toThrow(
      "found no modules under",
    );
  });

  it("refuses to count edges without the TypeScript extractor", () => {
    const typescript = {
      name: "typescript",
      version: ">=2",
      currentVersion: "-",
    };
    expect(() => {
      requireTypeScriptExtractor([{ ...typescript, available: false }]);
    }).toThrow("cannot load its TypeScript extractor");
    expect(() => {
      requireTypeScriptExtractor([{ ...typescript, available: true }]);
    }).not.toThrow();
  });

  it("refuses an empty source root", async () => {
    await mkdir(path.join(packageRoot, "src"));
    await expect(
      cruiseModuleGraph({ packageRoot, definition: {} }),
    ).rejects.toThrow("found no modules under");
  });
});
