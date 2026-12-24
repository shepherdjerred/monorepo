import { afterEach, beforeEach, describe, expect, test } from "vitest";
import { fingerprintTasks } from "./fingerprint.ts";
import type { GitFixture } from "./git-fixture.ts";
import { readBlobs, readTree } from "./tree.ts";
import {
  createMonorepoFixture,
  describeFixture,
  fixtureFingerprints,
  lockfile,
  rootManifest,
  turboConfig,
} from "./turbo-fixture.ts";

const ALPHA = "alpha#test:extended";
const BETA = "beta#test:extended";

let fixture: GitFixture;

beforeEach(async () => {
  fixture = await createMonorepoFixture();
});

afterEach(async () => {
  await fixture.remove();
});

/** The extended tasks whose fingerprint a committed edit changes. */
async function changedBy(file: string, text: string): Promise<string[]> {
  const before = await fixtureFingerprints(fixture);
  await fixture.put(file, text);
  fixture.commit(`edit ${file}`);
  const after = await fixtureFingerprints(fixture);
  return [...before.keys()].filter((id) => before.get(id) !== after.get(id));
}

describe("task fingerprints", () => {
  test("covers exactly the extended tasks and depends only on content", async () => {
    const first = await fixtureFingerprints(fixture);
    expect([...first.keys()]).toEqual([ALPHA, BETA]);
    for (const value of first.values())
      expect(value).toMatch(/^[0-9a-f]{20}$/u);
    fixture.commit("an empty commit");
    expect(await fixtureFingerprints(fixture)).toEqual(first);
  });

  test.each([
    ["its own workspace", "pkgs/alpha/index.ts", [ALPHA]],
    ["a new file in its workspace", "pkgs/alpha/notes.md", [ALPHA]],
    ["a workspace it depends on", "pkgs/lib/index.ts", [ALPHA]],
    ["an unrelated workspace", "pkgs/docs/index.ts", []],
    ["a root file nothing declares", "README.md", []],
    ["a Turbo global file", "tsconfig.base.json", [ALPHA, BETA]],
    ["the shared test runner", "runner/run.ts", [ALPHA, BETA]],
    ["a declared input outside its workspace", "shared/contract.json", [BETA]],
    ["an input of a root task it depends on", "engines.ts", [ALPHA]],
  ])("an edit to %s (%s) changes %j", async (_, file, expected) => {
    expect(await changedBy(file, "edited\n")).toEqual(expected);
  });

  test("a lockfile edit changes the tasks whose packages resolve differently", async () => {
    expect(await changedBy("bun.lock", lockfile({ docs: "zod@5" }))).toEqual(
      [],
    );
    expect(await changedBy("bun.lock", lockfile({ lib: "zod@5" }))).toEqual([
      ALPHA,
    ]);
    expect(
      await changedBy("bun.lock", lockfile({ lib: "zod@5", "//": "turbo@3" })),
    ).toEqual([ALPHA, BETA]);
  });

  test("root package.json counts except for the fields attributed elsewhere", async () => {
    expect(
      await changedBy(
        "package.json",
        rootManifest({ scripts: { a: "b" }, catalog: { zod: "5" } }),
      ),
    ).toEqual([]);
    expect(
      await changedBy(
        "package.json",
        rootManifest({ packageManager: "bun@2" }),
      ),
    ).toEqual([ALPHA, BETA]);
  });

  test("turbo.json counts except for comments and unrelated tasks", async () => {
    expect(
      await changedBy("turbo.json", turboConfig({ comment: "reworded" })),
    ).toEqual([]);
    expect(
      await changedBy(
        "turbo.json",
        turboConfig({ extra: { globalEnv: ["CI"] } }),
      ),
    ).toEqual([ALPHA, BETA]);
  });

  test("the definition and command of every task in the graph count", async () => {
    const dryRun = await describeFixture(fixture.root);
    const before = await fingerprintTasks(fixture.root, "HEAD", dryRun);
    const after = await fingerprintTasks(fixture.root, "HEAD", {
      ...dryRun,
      tasks: dryRun.tasks.map((task) =>
        task.taskId === "lib#build" ? { ...task, command: "other" } : task,
      ),
    });
    expect(after.get(ALPHA)).not.toBe(before.get(ALPHA));
    expect(after.get(BETA)).toBe(before.get(BETA));
  });

  test("an incomplete graph fails instead of leaving something out", async () => {
    const dryRun = await describeFixture(fixture.root);
    await expect(
      fingerprintTasks(fixture.root, "HEAD", {
        ...dryRun,
        tasks: dryRun.tasks.filter((task) => task.taskId !== "lib#build"),
      }),
    ).rejects.toThrow("does not contain lib#build");
    await fixture.put("turbo.json", turboConfig().replace("run.ts", "gone.ts"));
    fixture.commit("rename the runner input");
    await expect(fixtureFingerprints(fixture)).rejects.toThrow(
      "matches no file",
    );
  });
});

describe("reading a tree", () => {
  test("lists files and directories, and reads blobs in any encoding", async () => {
    await fixture.put("pkgs/ünïcode.txt", "héllo\n");
    fixture.commit("unicode");
    const tree = await readTree(fixture.root, "HEAD");
    expect(tree.get("pkgs/alpha")).toBe(
      `040000 ${fixture.git("rev-parse", "HEAD:pkgs/alpha")}`,
    );
    expect(tree.has("pkgs/ünïcode.txt")).toBe(true);
    expect(
      await readBlobs(fixture.root, "HEAD", [
        "pkgs/ünïcode.txt",
        "missing.txt",
        "README.md",
      ]),
    ).toEqual(
      new Map([
        ["pkgs/ünïcode.txt", "héllo\n"],
        ["README.md", "# Root\n"],
      ]),
    );
  });

  test("fails outside a repository", async () => {
    await expect(readBlobs("/", "HEAD", ["x"])).rejects.toThrow("cat-file");
  });
});
