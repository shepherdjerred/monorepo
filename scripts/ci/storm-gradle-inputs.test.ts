import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import path from "node:path";
import { expect, test } from "vitest";
import { z } from "zod";
import { REPOSITORY, TURBO } from "../checks/turbo/turbo-cli.ts";
import { undeclaredReaderFilters } from "./undeclared-readers.ts";

const storm = "@shepherdjerred/the-storm";
const ui = "packages/mc-harness/src/protocol/client-ui.json";
const contracts = [
  "packages/storm-stats/contracts/ingest-v1.json",
  "packages/storm-stats/contracts/ingest-samples.json",
];
const summary = z.object({
  tasks: z.array(z.object({ taskId: z.string(), hash: z.string() })),
});

function hashes(cwd: string) {
  const result = Bun.spawnSync(
    [
      TURBO,
      "run",
      "build",
      "test",
      "test:ci:jvm",
      `--filter=${storm}`,
      "--dry=json",
      "--cache=local:",
    ],
    {
      cwd,
      env: {
        ...Bun.env,
        TURBO_BINARY_PATH: undefined,
        TURBO_TELEMETRY_DISABLED: "1",
      },
      windowsHide: true,
    },
  );
  expect(result.exitCode, result.stderr.toString()).toBe(0);
  const { tasks } = summary.parse(JSON.parse(result.stdout.toString()));
  return new Map(tasks.map(({ taskId, hash }) => [taskId, hash]));
}

test("a Storm ingest contract edit selects its Java consumer", () => {
  for (const file of contracts)
    expect(undeclaredReaderFilters([file])).toContain(`--filter=${storm}`);
  expect(
    undeclaredReaderFilters(["packages/storm-stats/contracts/other.json"]),
  ).not.toContain(`--filter=${storm}`);
});

test("Storm hashes the client resource at build time and ingest contracts only at test time", async () => {
  const dir = await mkdtemp(path.join(tmpdir(), "storm-gradle-inputs-"));
  try {
    const write = (file: string, value: unknown) =>
      Bun.write(path.join(dir, file), JSON.stringify(value));
    await write("package.json", {
      name: "storm-gradle-fixture",
      private: true,
      packageManager: `bun@${Bun.version}`,
      workspaces: ["packages/*"],
    });
    await write("packages/script-kit/package.json", {
      name: "@shepherdjerred/script-kit",
      scripts: { "ensure-prisma-engines": "true" },
    });
    // Use the real commands without workspace dependencies that could mask missing inputs.
    const manifest = z.object({
      name: z.string(),
      scripts: z.record(z.string(), z.string()),
    });
    const pkg = "packages/the-storm/package.json";
    await write(
      pkg,
      manifest.parse(await Bun.file(path.join(REPOSITORY, pkg)).json()),
    );
    for (const file of ["turbo.json", "packages/the-storm/turbo.json"])
      await Bun.write(
        path.join(dir, file),
        Bun.file(path.join(REPOSITORY, file)),
      );
    for (const file of [ui, ...contracts]) await write(file, { version: 1 });

    let before = hashes(dir);
    for (const file of [ui, ...contracts]) {
      await write(file, { version: 2 });
      const after = hashes(dir);
      for (const task of [
        "build",
        "typecheck:plugin",
        "lint:plugin",
        "typecheck:client",
        "lint:client",
        "test:ci:jvm",
        "test",
      ]) {
        const id = `${storm}#${task}`;
        expect(before.has(id)).toBe(true);
        expect(after.has(id)).toBe(true);
        const changed = file === ui || task.startsWith("test");
        expect(after.get(id) !== before.get(id), `${file} → ${id}`).toBe(
          changed,
        );
      }
      before = after;
    }
    for (const [file, affected] of [
      ["plugin/modules/shards/src/main/java/Shards.java", ["plugin"]],
      ["client/src/main/java/Client.java", ["client"]],
      ["plugin/build-logic/src/main/kotlin/Build.kt", ["client", "plugin"]],
      [
        "client/src/main/java/com/shepherdjerred/thestorm/client/wire/Codec.java",
        ["client", "plugin"],
      ],
    ] as const) {
      await write(`packages/the-storm/${file}`, {});
      const after = hashes(dir);
      for (const target of ["plugin", "client"]) {
        for (const step of ["build", "typecheck", "lint"]) {
          const id = `${storm}#${step}:${target}`;
          expect(before.has(id) && after.has(id)).toBe(true);
          expect(after.get(id) !== before.get(id), `${file} → ${id}`).toBe(
            affected.some((part) => part === target),
          );
        }
      }
      before = after;
    }
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test("a nested advancement selects Stats, which reads the whole catalog", () => {
  const catalog =
    "packages/the-storm/plugin/modules/advancements/src/main/resources/datapacks/quiet-iron-pick/data/thestorm/advancement";
  for (const file of ["a_survival.json", "d_spells/first.json"])
    expect(undeclaredReaderFilters([`${catalog}/${file}`])).toContain(
      "--filter=@shepherdjerred/storm-stats",
    );
});
