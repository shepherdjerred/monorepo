import { describe, expect, test } from "vitest";

import {
  buildImportGraph,
  type MentionedFile,
  type RepositoryModel,
  type TaskSummary,
} from "./source-graph.ts";
import {
  directTestErrors,
  type Exemptions,
  findUnhashedReads,
} from "./unhashed-reads.ts";

const DATA = "packages/hub/src/data.json";
const MENTIONED: readonly MentionedFile[] = [
  { file: DATA, names: (text) => text.includes("hub/src/data.json") },
];
const NONE: Exemptions = { namesWithoutReading: [], unreachedByCommand: [] };

type Fixture = {
  readonly files: Record<string, string>;
  readonly tasks: readonly Partial<TaskSummary>[];
};

/** Workspace "@demo/<name>" lives at packages/<name>. */
function model(fixture: Fixture): RepositoryModel {
  const files = Object.keys(fixture.files);
  const names = [
    ...new Set(files.map((file) => file.split("/")[1] ?? "")),
  ].filter((name) => name !== "");
  return {
    files,
    workspaces: names.map((name) => ({
      name: `@demo/${name}`,
      directory: `packages/${name}`,
    })),
    tasks: fixture.tasks.map((task) => {
      const { taskId = "" } = task;
      const [name = "", kind = ""] = taskId.split("#");
      return {
        taskId,
        package: name,
        task: kind,
        directory: `packages/${name.replace("@demo/", "")}`,
        command: "run",
        cache: true,
        dependencies: [],
        inputs: [],
        ...task,
      };
    }),
    isGlobal: () => false,
    read: (file) => fixture.files[file],
    // "@demo/hub/<path>" exports packages/hub/src/<path>.
    resolve: (specifier) => {
      const match = /^@demo\/([^/]+)\/(.+)$/u.exec(specifier);
      const base = `packages/${match?.[1] ?? ""}/src/${match?.[2] ?? ""}`;
      return [base, `${base}.ts`].find(
        (file) => match !== null && fixture.files[file] !== undefined,
      );
    },
    packageScripts: () => ({}),
  };
}

function findings(fixture: Fixture, exemptions: Exemptions = NONE) {
  const repository = model(fixture);
  const report = findUnhashedReads(
    repository,
    buildImportGraph(repository, MENTIONED),
    exemptions,
  );
  return {
    reads: report.findings.map(
      (finding) => `${finding.taskId} ${finding.file}`,
    ),
    stale: report.stale,
  };
}

const HUB_FILES = {
  "packages/hub/src/index.ts": "export const schema = 1;\n",
  [DATA]: '{"version":"1.0.0"}\n',
  "packages/hub/src/typed.ts":
    'import data from "./data.json" with { type: "json" };\nexport type Data = typeof data;\n',
};
// The hub's build hash leaves data.json out, as version-catalog does.
const HUB_BUILD: Partial<TaskSummary> = {
  taskId: "@demo/hub#build",
  command: "bun build ./src/index.ts --outdir dist",
  inputs: ["packages/hub/src/index.ts", "packages/hub/src/typed.ts"],
};

function consumer(
  name: string,
  source: string,
  extraInputs: readonly string[] = [],
): Fixture {
  const file = `packages/${name}/src/main.ts`;
  return {
    files: { ...HUB_FILES, [file]: source },
    tasks: [
      HUB_BUILD,
      ...["typecheck", "lint", "test", "test:ci"].map((kind) => ({
        taskId: `@demo/${name}#${kind}`,
        dependencies: ["@demo/hub#build"],
        inputs: [file, ...extraInputs],
      })),
    ],
  };
}

describe("unhashed reads", () => {
  test("a source consumer must hash transitive CLI imports even when the binary is built", () => {
    const entry = "packages/app/src/main.ts";
    const shared = "packages/hub/src/shared.ts";
    const cli = "packages/hub/src/cli.ts";
    const library = "@demo/hub#build:library";
    const reads = (dependencies: string[], extraInputs: string[] = []) =>
      findings({
        files: {
          [entry]: 'import { value } from "@demo/hub/shared";\n',
          [shared]: 'export { value } from "./cli.ts";\n',
          [cli]: "export const value = 1;\n",
        },
        tasks: [
          { taskId: "@demo/hub#build", inputs: [shared, cli] },
          {
            taskId: library,
            command: "<NONEXISTENT>",
            inputs: [shared],
            dependencies,
          },
          {
            taskId: "@demo/app#test:ci",
            inputs: [entry, ...extraInputs],
            dependencies: [library],
          },
        ],
      }).reads;
    expect(reads([])).toEqual([`@demo/app#test:ci ${cli}`]);
    expect(reads(["@demo/hub#build"])).toEqual([]);
    expect(reads([], [cli])).toEqual([]);
  });

  test("an importer of the left-out file fails every task until it hashes the file", () => {
    const source =
      'import data from "@demo/hub/data.json" with { type: "json" };\nexport const v = data.version;\n';
    expect(findings(consumer("reader", source)).reads).toEqual([
      `@demo/reader#lint ${DATA}`,
      `@demo/reader#test ${DATA}`,
      `@demo/reader#test:ci ${DATA}`,
      `@demo/reader#typecheck ${DATA}`,
    ]);
    expect(findings(consumer("reader", source, [DATA])).reads).toEqual([]);
  });

  test("an importer of the schema only is not a reader", () => {
    expect(
      findings(
        consumer("bystander", 'import { schema } from "@demo/hub/index";\n'),
      ).reads,
    ).toEqual([]);
  });

  test.each([
    ["a type-only import", 'import type { Data } from "@demo/hub/typed";\n'],
    ["export * as", 'export * as hub from "@demo/hub/typed";\n'],
    ["export type * as", 'export type * as hub from "@demo/hub/typed";\n'],
    ["a JSDoc import", '/** @import { Data } from "@demo/hub/typed" */\n'],
  ])("%s reaches the file through the module that imports it", (_, source) => {
    expect(findings(consumer("typed", source)).reads).toContain(
      `@demo/typed#typecheck ${DATA}`,
    );
  });

  test("a path read fails the tasks that run code, not typecheck or lint", () => {
    const source =
      'export const read = () => Bun.file("packages/hub/src/data.json").json();\n';
    expect(findings(consumer("path", source)).reads).toEqual([
      `@demo/path#test ${DATA}`,
      `@demo/path#test:ci ${DATA}`,
    ]);
  });

  test("a relative URL read is a run-time read of that file", () => {
    const fixture: Fixture = {
      files: {
        ...HUB_FILES,
        "packages/hub/src/notes.json": "{}\n",
        "packages/url/src/main.ts":
          'const raw = await Bun.file(new URL("../../hub/src/notes.json", import.meta.url)).text();\n',
      },
      tasks: [
        HUB_BUILD,
        ...["lint", "test"].map((kind) => ({
          taskId: `@demo/url#${kind}`,
          dependencies: ["@demo/hub#build"],
          inputs: ["packages/url/src/main.ts"],
        })),
      ],
    };
    expect(findings(fixture).reads).toEqual([
      "@demo/url#test packages/hub/src/notes.json",
    ]);
  });

  test("a mention in a comment is not a read", () => {
    expect(
      findings(consumer("comment", "// see packages/hub/src/data.json\n"))
        .reads,
    ).toEqual([]);
  });

  test("a hub build that bundles its own left-out file fails", () => {
    const fixture: Fixture = {
      files: {
        ...HUB_FILES,
        "packages/hub/src/index.ts": 'export { default } from "./data.json";\n',
      },
      tasks: [HUB_BUILD],
    };
    expect(findings(fixture).reads).toEqual([`@demo/hub#build ${DATA}`]);
  });

  test("a Vite build follows only the page's script, not the server", () => {
    const files = {
      ...HUB_FILES,
      "packages/web/index.html":
        '<script type="module" src="/src/client/main.tsx"></script>\n',
      "packages/web/vite.config.ts": "export default {};\n",
      "packages/web/src/client/main.tsx": "export const app = 1;\n",
      "packages/web/src/server/app.ts":
        'import data from "@demo/hub/data.json" with { type: "json" };\nexport const v = data;\n',
    };
    const build: Partial<TaskSummary> = {
      taskId: "@demo/web#build",
      command: "vite build",
      dependencies: ["@demo/hub#build"],
      inputs: Object.keys(files).filter((file) =>
        file.startsWith("packages/web/"),
      ),
    };
    expect(findings({ files, tasks: [HUB_BUILD, build] }).reads).toEqual([]);
    const bundled = {
      ...files,
      "packages/web/src/client/main.tsx":
        'export { v } from "../server/app.ts";\n',
    };
    expect(
      findings({ files: bundled, tasks: [HUB_BUILD, build] }).reads,
    ).toEqual([`@demo/web#build ${DATA}`]);
  });

  test("a task that depends on a task hashing the file is covered", () => {
    const fixture = consumer(
      "covered",
      'import data from "@demo/hub/data.json" with { type: "json" };\n',
    );
    const generate: Partial<TaskSummary> = {
      taskId: "@demo/covered#generate",
      inputs: [DATA],
    };
    expect(
      findings({
        files: fixture.files,
        tasks: [
          ...fixture.tasks.map((task) => ({
            ...task,
            dependencies: [
              ...(task.dependencies ?? []),
              "@demo/covered#generate",
            ],
          })),
          generate,
        ],
      }).reads,
    ).toEqual([]);
  });

  test("exemptions remove reviewed reads and fail once they no longer apply", () => {
    const path = consumer(
      "named",
      'export const where = "packages/hub/src/data.json";\n',
    );
    const exemptions: Exemptions = {
      namesWithoutReading: [
        { source: "packages/named/src/main.ts", file: DATA, reason: "label" },
      ],
      unreachedByCommand: [
        { taskId: "@demo/named#lint", file: DATA, reason: "stale" },
      ],
    };
    const report = findings(path, exemptions);
    expect(report.reads).toEqual([]);
    expect(report.stale).toEqual([
      `@demo/named#lint no longer reaches ${DATA}; delete its unreachedByCommand exemption`,
    ]);
    const renamed = consumer("named", "export const where = 1;\n");
    expect(findings(renamed, exemptions).stale).toContain(
      `packages/named/src/main.ts no longer names ${DATA}; delete its namesWithoutReading exemption`,
    );
  });

  test("a run without an exempted task cannot show the exemption is stale", () => {
    const exemptions: Exemptions = {
      namesWithoutReading: [],
      unreachedByCommand: [
        { taskId: "@demo/elsewhere#build", file: DATA, reason: "not run" },
      ],
    };
    expect(
      findings(consumer("bystander", "export const x = 1;\n"), exemptions)
        .stale,
    ).toEqual([]);
  });
});

describe("preflight for newly introduced test data", () => {
  const testFile = "packages/app/src/read.test.ts";
  const pathRead = 'new URL("../../hub/src/data.json",import.meta.url)';
  const added = new Map([[testFile, new Set([DATA])]]);
  const group = "@demo/app#test:ci:shard";
  function example(text: string, hashed = false) {
    return model({
      files: {
        [testFile]: text,
        [DATA]: "{}",
        "packages/hub/src/loader.ts": 'new URL("./data.json",import.meta.url)',
      },
      tasks: [
        { taskId: "@demo/app#test:ci", dependencies: [group] },
        {
          taskId: group,
          inputs: [testFile],
          dependencies: ["@demo/hub#build"],
        },
        {
          taskId: "@demo/app#test:ci:retired",
          inputs: [testFile],
          dependencies: ["@demo/hub#build"],
        },
        {
          taskId: "@demo/app#test",
          inputs: [testFile],
          dependencies: ["@demo/hub#build"],
        },
        { taskId: "@demo/hub#build", inputs: hashed ? [DATA] : [] },
      ],
    });
  }

  test("only reports a direct read in a reachable CI group", () => {
    expect(directTestErrors(example(pathRead), added)).toEqual([
      expect.stringContaining(group + " reads " + DATA),
    ]);
    expect(directTestErrors(example(pathRead, true), added)).toEqual([]);
  });
  test("a build outside the test dependency chain cannot supply its input", () => {
    const fixture = example(pathRead, true);
    const independent = {
      ...fixture,
      tasks: fixture.tasks.map((task) =>
        task.taskId === group ? { ...task, dependencies: [] } : task,
      ),
    };
    expect(directTestErrors(independent, added)).toEqual([
      expect.stringContaining(group + " reads " + DATA),
    ]);
  });
  test("leaves unrelated and indirect reads to the full audit", () => {
    expect(directTestErrors(example(pathRead), new Map())).toEqual([]);
    expect(
      directTestErrors(example('import "@demo/hub/loader"'), added),
    ).toEqual([]);
  });
});
