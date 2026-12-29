import { expect, test } from "vitest";
import {
  buildImportGraph,
  CATALOG,
  FLAG_USAGE,
  type RepositoryModel,
  scanSource,
} from "./source-graph.ts";

const spec = "packages/app/read.test.ts";
const helper = "packages/app/lib/index.ts";
const entry = "packages/shared/src/index.ts";
const page = "packages/app/page.astro";
const shell = "packages/app/check.sh";

function repository(): RepositoryModel {
  const sources = new Map([
    [
      spec,
      [
        'import "./lib";',
        'import "./lib/index.js";',
        'import "./missing";',
        'import "third-party";',
        'import "@demo/shared";',
        'import.meta.resolve("#helper");',
        'new URL("../version-catalog/src/catalog.json", import.meta.url);',
        'new URL("../missing.json", import.meta.url);',
        'path.join(import.meta.dir, "..", "version-catalog", "src", "catalog.json");',
        `// ${FLAG_USAGE} is only a comment`,
      ].join("\n"),
    ],
    [page, '---\nimport "#helper";\nawait import("@demo/shared");\n---'],
    [shell, `cat ${FLAG_USAGE}`],
  ]);
  return {
    files: [...sources.keys(), helper, entry, CATALOG, FLAG_USAGE],
    workspaces: [
      { name: "@demo/app", directory: "packages/app" },
      { name: "@demo/shared", directory: "packages/shared" },
    ],
    tasks: [
      {
        taskId: "@demo/shared#build",
        package: "@demo/shared",
        task: "build",
        directory: "packages/shared",
        command: "bun run build",
        cache: true,
        dependencies: [],
        inputs: [entry, "packages/shared/src/deleted.ts"],
      },
    ],
    isGlobal: () => false,
    packageScripts: () => ({}),
    read: (file) => sources.get(file),
    resolve: (id) => (id === "#helper" ? helper : undefined),
  };
}

test("keeps runtime reads separate from resolved module edges in a partial test scan", () => {
  const model = repository();
  const graph = buildImportGraph(model);
  // The helper is referenced by directory, emitted JS name and alias. The
  // shared workspace has no dist yet, so it contributes existing build inputs.
  expect(graph.imports.get(spec)).toEqual([helper, entry]);
  expect(graph.imports.get(page)).toEqual([helper, entry]);
  expect(graph.imports.has(shell)).toBe(false);
  expect(graph.mentions).toEqual(
    new Map([
      [spec, [CATALOG]],
      [shell, [FLAG_USAGE]],
    ]),
  );
});

test("restricts the early graph to supplied scans even if other sources are readable", () => {
  const model = repository();
  const scan = scanSource(spec, model.read(spec) ?? "");
  const graph = buildImportGraph({
    ...model,
    scan: (file) => (file === spec ? scan : undefined),
  });
  expect(graph.imports).toEqual(new Map([[spec, [helper, entry]]]));
  expect(graph.mentions).toEqual(new Map([[spec, [CATALOG]]]));
});

test("retains a possible data read if broken test syntax prevents stripping comments", () => {
  expect(scanSource(spec, `const = ; // ${FLAG_USAGE}`).named).toEqual([
    FLAG_USAGE,
  ]);
});
