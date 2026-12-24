import { describe, expect, test } from "vitest";
import { extendedTasks, parseDryRun, type DryRun } from "./selection.ts";

function task(
  taskId: string,
  command: string,
  definition: { dependsOn?: string[]; inputs?: string[] } = {},
): DryRun["tasks"][number] {
  const [pkg = "", name = ""] = taskId.split("#");
  return {
    taskId,
    task: name,
    package: pkg,
    command,
    directory: "",
    inputs: {},
    hashOfExternalDependencies: "",
    dependencies: [],
    resolvedTaskDefinition: {
      dependsOn: definition.dependsOn ?? ["^build"],
      inputs: definition.inputs ?? [],
    },
  };
}

const DRY_RUN: DryRun = {
  tasks: [
    task("@x/golink#test:extended", "bun run-ci-test.ts --tier extended"),
    task("@x/docs#test:extended", "<NONEXISTENT>"),
    task("@x/storm#test:extended", "<NONEXISTENT>", {
      dependsOn: ["test:extended:jvm"],
    }),
    task("@x/storm#test:extended:jvm", "bun run-ci-test.ts --group jvm"),
    task("@x/golink#build", "tsc"),
    task("//#test:extended", "bun check-install-projection.ts drift", {
      dependsOn: [],
      inputs: ["!**/node_modules/**", "bun.lock", "packages/**/package.json"],
    }),
  ],
  globalCacheInputs: {
    files: { ".mise.toml": "abc", "patches/a.patch": "d" },
    hashOfExternalDependencies: "",
  },
};

describe("extendedTasks", () => {
  test("keeps extended tasks with a command, groups included", () => {
    expect(extendedTasks(DRY_RUN)).toEqual([
      "//#test:extended",
      "@x/golink#test:extended",
      "@x/storm#test:extended:jvm",
    ]);
  });

  test("drops a self-contained root task whose inputs the change leaves alone", () => {
    expect(extendedTasks(DRY_RUN, ["AGENTS.md"])).toEqual([
      "@x/golink#test:extended",
      "@x/storm#test:extended:jvm",
    ]);
    expect(
      extendedTasks(DRY_RUN, ["packages/node_modules/x/package.json"]),
    ).not.toContain("//#test:extended");
  });

  test("keeps the root task when an input or a global input changes", () => {
    for (const changed of [
      "bun.lock",
      "packages/golink/package.json",
      "patches/a.patch",
    ]) {
      expect(extendedTasks(DRY_RUN, [changed])).toContain("//#test:extended");
    }
  });

  test("never narrows a root task with default inputs or dependencies", () => {
    const dryRun: DryRun = {
      ...DRY_RUN,
      tasks: [
        task("//#test:extended", "run", {
          dependsOn: [],
          inputs: ["$TURBO_DEFAULT$"],
        }),
        task("//#test:extended:deps", "run", {
          dependsOn: ["build"],
          inputs: ["bun.lock"],
        }),
      ],
    };
    expect(extendedTasks(dryRun, ["AGENTS.md"])).toEqual([
      "//#test:extended",
      "//#test:extended:deps",
    ]);
  });

  test("parses Turbo's dry-run JSON and rejects another shape", () => {
    expect(parseDryRun(JSON.stringify(DRY_RUN))).toEqual(DRY_RUN);
    expect(() => parseDryRun(JSON.stringify({ tasks: [] }))).toThrow();
  });
});
